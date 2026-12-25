-- 전자계약 서식(본문+변동 칸)과 회사 서명자 이름. 본문은 암호화해 저장하고 판은 추가만 한다.
ALTER TABLE econtract_drafts DROP CONSTRAINT econtract_drafts_template_check;
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_template_check CHECK (template ~ '^[a-z-]{1,40}-v[0-9]$');
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD COLUMN company_signer_name text CHECK (length(btrim(company_signer_name)) BETWEEN 1 AND 80);
--> statement-breakpoint
-- 회사 서명자는 PRD대로 활성 계정이면 된다(X2). 사원 연결 조건을 없앤다.
CREATE OR REPLACE FUNCTION app_econtract_parties(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT app_econtract_hr(p_employee) AND p_employee_user <> p_company_user
    AND app_econtract_active_user(p_employee_user) AND app_econtract_active_user(p_company_user)
    AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_employee_user AND u.employee_id = p_employee)
    AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
      WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))
$$;
--> statement-breakpoint
-- 사원과 연결된 서명자는 사원 이름을 쓰고, 연결되지 않은 서명자만 이름을 따로 받는다.
CREATE FUNCTION guard_econtract_signer_name() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM app_tenant_id() OR (NEW.company_signer_name IS NULL) IS DISTINCT FROM EXISTS (SELECT 1 FROM public.users u
    WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.company_signer_id AND u.employee_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Contract signer name mismatch';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER econtract_signer_name_guard BEFORE INSERT ON econtract_drafts FOR EACH ROW EXECUTE FUNCTION guard_econtract_signer_name();
--> statement-breakpoint
CREATE FUNCTION app_econtract_template_manager() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT app_econtract_actor() AND app_has_role('hr', true)
$$;
--> statement-breakpoint
CREATE TABLE econtract_templates (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind ~ '^[a-z-]{1,40}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped')),
  revision integer NOT NULL CHECK (revision > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE econtract_template_versions (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
  template_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 100000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text,
  PRIMARY KEY (tenant_id,template_id,revision),
  FOREIGN KEY (tenant_id,template_id) REFERENCES econtract_templates(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
ALTER TABLE econtract_templates ADD CONSTRAINT econtract_template_current
  FOREIGN KEY (tenant_id,id,revision) REFERENCES econtract_template_versions(tenant_id,template_id,revision)
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE TRIGGER econtract_template_version_transaction BEFORE INSERT ON econtract_template_versions
  FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
ALTER TABLE econtract_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE econtract_template_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_templates USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_template_versions USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
-- 모든 HR이 보고 쓰며 전사 HR만 고친다.
CREATE POLICY hr_read ON econtract_templates AS RESTRICTIVE
  USING (app_econtract_actor() AND app_has_role('hr')) WITH CHECK (app_econtract_template_manager());
--> statement-breakpoint
CREATE POLICY hr_read ON econtract_template_versions AS RESTRICTIVE
  USING (app_econtract_actor() AND app_has_role('hr')) WITH CHECK (app_econtract_template_manager());
--> statement-breakpoint
CREATE POLICY new_template ON econtract_templates AS RESTRICTIVE FOR INSERT WITH CHECK (
  status = 'active' AND revision = 1 AND created_by = app_user_id() AND created_at = now());
--> statement-breakpoint
CREATE POLICY new_template_version ON econtract_template_versions AS RESTRICTIVE FOR INSERT WITH CHECK (
  created_by = app_user_id() AND created_at = now() AND EXISTS (SELECT 1 FROM econtract_templates t
    WHERE t.tenant_id = econtract_template_versions.tenant_id AND t.id = template_id AND t.status = 'active'
      AND econtract_template_versions.revision IN (t.revision, t.revision + 1)));
--> statement-breakpoint
REVOKE ALL ON econtract_templates, econtract_template_versions FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON econtract_templates, econtract_template_versions TO app_user;
--> statement-breakpoint
GRANT UPDATE (revision,status) ON econtract_templates TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_templates, econtract_template_versions TO operator_archive_check_owner;
--> statement-breakpoint
CREATE FUNCTION guard_econtract_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF OLD.status <> 'active' OR NOT app_econtract_template_manager()
    OR NEW.revision <> OLD.revision + (CASE WHEN NEW.status = 'active' THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'Invalid contract template transition';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER econtract_template_guard BEFORE UPDATE ON econtract_templates FOR EACH ROW EXECUTE FUNCTION guard_econtract_template();
--> statement-breakpoint
CREATE FUNCTION check_econtract_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE expected_action text;
BEGIN
  expected_action := CASE WHEN TG_OP = 'INSERT' THEN 'econtract.template.create'
    WHEN NEW.status = 'stopped' THEN 'econtract.template.stop' ELSE 'econtract.template.revise' END;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.id
    AND a.actor_user_id = app_user_id() AND a.action = expected_action
    AND a.detail->>'revision' = NEW.revision::text AND a.write_transaction_id = txid_current()::text) THEN
    RAISE EXCEPTION 'Contract template audit required';
  END IF;
  IF NEW.status = 'active' AND NOT EXISTS (SELECT 1 FROM public.econtract_template_versions v
    WHERE v.tenant_id = NEW.tenant_id AND v.template_id = NEW.id AND v.revision = NEW.revision
      AND v.created_by = app_user_id() AND v.write_transaction_id = txid_current()::text) THEN
    RAISE EXCEPTION 'Contract template version required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_template_check AFTER INSERT OR UPDATE ON econtract_templates
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_template();
--> statement-breakpoint
CREATE FUNCTION check_econtract_template_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.econtract_templates t WHERE t.tenant_id = NEW.tenant_id
    AND t.id = NEW.template_id AND t.revision >= NEW.revision)
    OR NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.template_id
      AND a.actor_user_id = NEW.created_by AND a.detail->>'revision' = NEW.revision::text
      AND a.action = CASE WHEN NEW.revision = 1 THEN 'econtract.template.create' ELSE 'econtract.template.revise' END
      AND a.write_transaction_id = NEW.write_transaction_id) THEN
    RAISE EXCEPTION 'Contract template pointer and audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_template_version_check AFTER INSERT ON econtract_template_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_template_version();
--> statement-breakpoint
DROP FUNCTION app_econtract_documents(uuid,text,text,integer,integer);
--> statement-breakpoint
-- HR 목록과 상세 머리글. 계약 본문·이메일·계정 ID는 돌려주지 않는다. 날짜는 회사 시간 기준이다.
CREATE FUNCTION app_econtract_documents(p_document uuid, p_status text, p_query text, p_limit integer, p_offset integer)
RETURNS TABLE(id uuid, employee_name text, emp_no text, signer_name text, signer_emp_no text, template text, status text, revision integer,
  created_on text, requested_on text, due_on text, overdue boolean, parties_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id, e.name, e.emp_no, coalesce(p.company_signer_name, s.name), s.emp_no, p.template, p.status, p.revision,
    to_char(p.created_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(r.created_at AT TIME ZONE t.timezone,'YYYY-MM-DD'),
    to_char(r.due_on,'YYYY-MM-DD'), coalesce(p.status = 'requested' AND r.due_on < app_today(), false),
    app_econtract_parties(p.employee_id,p.employee_user_id,p.company_signer_id)
  FROM (
    SELECT d.* FROM public.econtract_drafts d JOIN public.employees x ON x.tenant_id = d.tenant_id AND x.id = d.employee_id
    WHERE d.tenant_id = app_tenant_id() AND (p_document IS NULL OR d.id = p_document)
      AND (p_status = '' OR d.status = p_status) AND length(p_query) <= 100
      AND (p_query = '' OR position(p_query in x.name) > 0 OR position(p_query in x.emp_no) > 0)
      AND app_econtract_hr(d.employee_id)
    ORDER BY d.created_at DESC, d.id LIMIT least(greatest(p_limit,0),51) OFFSET greatest(p_offset,0)
  ) p
  JOIN public.tenants t ON t.id = p.tenant_id
  JOIN public.employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
  LEFT JOIN public.users u ON u.tenant_id = p.tenant_id AND u.id = p.company_signer_id
  LEFT JOIN public.employees s ON s.tenant_id = u.tenant_id AND s.id = u.employee_id
  LEFT JOIN public.econtract_requests r ON r.tenant_id = p.tenant_id AND r.document_id = p.id AND r.revision = p.revision
  ORDER BY p.created_at DESC, p.id
$$;
--> statement-breakpoint
-- 사원은 이름·사번 두 글자부터, 사원과 연결되지 않은 계정은 로그인 이메일 전체가 같을 때만 찾는다. 이메일은 돌려주지 않는다.
CREATE OR REPLACE FUNCTION app_econtract_signers(p_query text)
RETURNS TABLE(user_id uuid, name text, emp_no text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT u.id, e.name, e.emp_no FROM public.users u
  LEFT JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id
  WHERE u.tenant_id = app_tenant_id() AND app_econtract_actor() AND app_has_role('hr')
    AND length(btrim(p_query)) BETWEEN 2 AND 254
    AND CASE WHEN u.employee_id IS NULL THEN lower(u.email) = lower(btrim(p_query))
      ELSE e.registered AND (position(btrim(p_query) in e.name) > 0 OR position(btrim(p_query) in e.emp_no) > 0) END
    AND app_econtract_active_user(u.id)
  ORDER BY e.emp_no, u.id LIMIT 21
$$;
--> statement-breakpoint
-- 고른 서명자의 이름과 사번. 사원과 연결되지 않은 계정이면 둘 다 비어 있다.
CREATE FUNCTION app_econtract_signer(p_user uuid)
RETURNS TABLE(name text, emp_no text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT e.name, e.emp_no FROM public.users u
  LEFT JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id
  WHERE u.tenant_id = app_tenant_id() AND u.id = p_user AND app_econtract_actor() AND app_has_role('hr')
    AND app_econtract_active_user(u.id)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION guard_econtract_signer_name(), app_econtract_template_manager(), guard_econtract_template(), check_econtract_template(), check_econtract_template_version(), app_econtract_documents(uuid,text,text,integer,integer), app_econtract_signer(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_template_manager(), app_econtract_documents(uuid,text,text,integer,integer), app_econtract_signer(uuid) TO app_user;
