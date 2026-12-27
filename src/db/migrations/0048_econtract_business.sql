-- 업무 계약 구역과 권한(X7~X9, Z1~Z10). HR 계약과 서로 볼 수 없다.
-- 구역은 서식 종류로 정해지는 계산 열이라 앱이 따로 적거나 바꿀 수 없다.
ALTER TABLE econtract_drafts ADD COLUMN area text NOT NULL
  GENERATED ALWAYS AS (CASE WHEN template LIKE 'business-%' THEN 'business' ELSE 'hr' END) STORED;
--> statement-breakpoint
ALTER TABLE econtract_templates ADD COLUMN area text NOT NULL
  GENERATED ALWAYS AS (CASE WHEN kind LIKE 'business-%' THEN 'business' ELSE 'hr' END) STORED;
--> statement-breakpoint
-- 업무 계약의 상대방은 외부인뿐이고 일괄 등록하지 않는다(Z5·Z10).
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_area CHECK (area = 'hr' OR (employee_id IS NULL AND batch_id IS NULL));
--> statement-breakpoint
-- author는 자기가 쓴 계약만, manager는 업무 계약 전체를 본다(X8).
CREATE TABLE econtract_business_access (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
  user_id uuid NOT NULL,
  level text NOT NULL CHECK (level IN ('author','manager')),
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,user_id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,granted_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
-- 시스템 관리자가 준다. 사용 중인 시스템 관리자가 둘 이상이면 자기에게는 줄 수 없다(Z1).
CREATE FUNCTION app_econtract_may_grant(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT NOT app_is_system() AND app_actor_ok() AND app_has_role('sysadmin') AND (p_user <> app_user_id() OR 1 = (
    SELECT count(*) FROM public.user_roles r JOIN public.users u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
    WHERE r.tenant_id = app_tenant_id() AND r.role = 'sysadmin' AND u.disabled_at IS NULL))
$$;
--> statement-breakpoint
ALTER TABLE econtract_business_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_business_access USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY own_or_admin ON econtract_business_access AS RESTRICTIVE FOR SELECT
  USING (app_actor_ok() AND NOT app_is_system() AND (user_id = app_user_id() OR app_has_role('sysadmin')));
--> statement-breakpoint
CREATE POLICY grant_insert ON econtract_business_access AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_econtract_may_grant(user_id) AND granted_by = app_user_id() AND granted_at = now());
--> statement-breakpoint
CREATE POLICY grant_update ON econtract_business_access AS RESTRICTIVE FOR UPDATE
  USING (app_econtract_may_grant(user_id)) WITH CHECK (app_econtract_may_grant(user_id) AND granted_by = app_user_id() AND granted_at = now());
--> statement-breakpoint
-- 거두는 일은 자기 권한이라도 시스템 관리자가 할 수 있다.
CREATE POLICY grant_delete ON econtract_business_access AS RESTRICTIVE FOR DELETE
  USING (app_actor_ok() AND NOT app_is_system() AND app_has_role('sysadmin'));
--> statement-breakpoint
REVOKE ALL ON econtract_business_access FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON econtract_business_access TO app_user;
--> statement-breakpoint
GRANT UPDATE (level,granted_by,granted_at) ON econtract_business_access TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_business_access TO operator_archive_check_owner;
--> statement-breakpoint
-- 주고 거둔 기록이 같은 트랜잭션에 없으면 커밋되지 않는다(X8).
CREATE FUNCTION check_econtract_business_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target uuid; wanted text;
BEGIN
  IF TG_OP = 'DELETE' THEN target := OLD.user_id; wanted := 'econtract.business.revoke';
  ELSE target := NEW.user_id; wanted := 'econtract.business.grant'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = app_tenant_id() AND a.target_id = target
    AND a.actor_user_id = app_user_id() AND a.action = wanted AND a.write_transaction_id = txid_current()::text
    AND (TG_OP = 'DELETE' OR a.detail->>'level' = NEW.level)) THEN
    RAISE EXCEPTION 'Contract access audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_business_access_check AFTER INSERT OR UPDATE OR DELETE ON econtract_business_access
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_business_access();
--> statement-breakpoint
CREATE FUNCTION app_econtract_business(p_manager boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT app_econtract_actor() AND EXISTS (SELECT 1 FROM public.econtract_business_access b
    WHERE b.tenant_id = app_tenant_id() AND b.user_id = app_user_id() AND (b.level = 'manager' OR NOT p_manager))
$$;
--> statement-breakpoint
-- 계약을 관리하는 사람. HR 역할로는 업무 계약을, 업무 계약 권한으로는 HR 계약을 볼 수 없다(X7).
CREATE FUNCTION app_econtract_manages(p_area text, p_employee uuid, p_creator uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN p_area = 'business' THEN app_econtract_business(true) OR (app_econtract_business() AND coalesce(p_creator = app_user_id(), false))
    WHEN p_area <> 'hr' THEN false
    WHEN p_employee IS NOT NULL THEN app_econtract_hr(p_employee)
    ELSE app_econtract_actor() AND app_has_role('hr') AND (app_has_role('hr', true) OR coalesce(p_creator = app_user_id(), false)) END
$$;
--> statement-breakpoint
DROP POLICY hr_only ON econtract_drafts;
--> statement-breakpoint
CREATE POLICY area_only ON econtract_drafts AS RESTRICTIVE
  USING (app_econtract_manages(area, employee_id, created_by)) WITH CHECK (app_econtract_manages(area, employee_id, created_by));
--> statement-breakpoint
-- 아래 함수들은 구역을 함께 보는 것만 앞 버전과 다르다. 외부 계약의 구역별 권한은 area_only 정책과 전환 가드가 확인한다.
CREATE OR REPLACE FUNCTION app_econtract_parties(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN p_employee IS NULL THEN app_econtract_actor() AND (app_has_role('hr') OR app_econtract_business()) ELSE app_econtract_hr(p_employee) END
    AND app_econtract_signers_ok(p_employee, p_employee_user, p_company_user)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_editable(p_document uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.econtract_drafts d
    LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_manages(d.area, d.employee_id, d.created_by)
      AND app_econtract_shown_status(d.status, r.due_on) IN ('draft','declined','recalled','expired'))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_econtract_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE outside boolean := OLD.employee_id IS NULL AND coalesce(app_econtract_external() = OLD.id, false);
BEGIN
  IF NEW.status IN ('company_signed','completed') THEN
    -- 서명한 본인의 이번 트랜잭션 서명 기록이 있어야 다음 상태로 간다.
    IF NEW.revision <> OLD.revision OR (OLD.status, NEW.status) NOT IN (('requested','company_signed'),('company_signed','completed'))
      OR NOT (app_econtract_actor() OR (outside AND NEW.status = 'completed'))
      OR NOT app_econtract_signers_ok(OLD.employee_id,OLD.employee_user_id,OLD.company_signer_id)
      OR NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = OLD.tenant_id AND r.document_id = OLD.id
        AND r.revision = OLD.revision AND r.due_on >= app_today())
      OR NOT EXISTS (SELECT 1 FROM public.econtract_signatures s WHERE s.tenant_id = OLD.tenant_id AND s.document_id = OLD.id
        AND s.revision = OLD.revision AND s.write_transaction_id = txid_current()::text
        AND s.party = CASE WHEN NEW.status = 'company_signed' THEN 'company' ELSE 'employee' END
        AND CASE WHEN NEW.status = 'company_signed' THEN s.signer_id = app_user_id() AND s.signer_id = OLD.company_signer_id
          WHEN OLD.employee_id IS NULL THEN outside AND s.signer_id IS NULL
          ELSE s.signer_id = app_user_id() AND s.signer_id = OLD.employee_user_id END) THEN
      RAISE EXCEPTION 'Invalid contract signature';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IN ('declined','recalled') THEN
    IF NEW.revision <> OLD.revision OR OLD.status NOT IN ('requested','company_signed')
      OR NOT (app_econtract_actor() OR (outside AND NEW.status = 'declined' AND OLD.status = 'company_signed'))
      OR NOT EXISTS (SELECT 1 FROM public.econtract_closures c WHERE c.tenant_id = OLD.tenant_id AND c.document_id = OLD.id
        AND c.revision = OLD.revision AND c.kind = NEW.status AND c.closed_by IS NOT DISTINCT FROM app_user_id()
        AND c.write_transaction_id = txid_current()::text)
      OR (NEW.status = 'recalled' AND NOT app_econtract_manages(OLD.area, OLD.employee_id, OLD.created_by))
      OR (NEW.status = 'declined' AND NOT outside AND app_user_id() IS DISTINCT FROM
        CASE WHEN OLD.status = 'requested' THEN OLD.company_signer_id ELSE OLD.employee_user_id END) THEN
      RAISE EXCEPTION 'Invalid contract closure';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT app_econtract_manages(OLD.area, OLD.employee_id, OLD.created_by) THEN RAISE EXCEPTION 'Invalid contract transition'; END IF;
  IF NEW.status = 'cancelled' THEN
    IF OLD.status <> 'draft' OR NEW.revision <> OLD.revision THEN RAISE EXCEPTION 'Invalid contract revision'; END IF;
  ELSIF NEW.status = 'requested' THEN
    IF OLD.status <> 'draft' OR NEW.revision <> OLD.revision
      OR NOT app_econtract_parties(OLD.employee_id,OLD.employee_user_id,OLD.company_signer_id) THEN
      RAISE EXCEPTION 'Invalid contract request';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = NEW.tenant_id AND r.document_id = NEW.id
      AND r.revision = NEW.revision AND r.created_by = app_user_id() AND r.write_transaction_id = txid_current()::text) THEN
      RAISE EXCEPTION 'Contract request required';
    END IF;
  ELSIF NEW.status = 'draft' THEN
    IF NOT app_econtract_editable(OLD.id) OR NEW.revision <> OLD.revision + 1
      OR NOT app_econtract_parties(OLD.employee_id,OLD.employee_user_id,OLD.company_signer_id) THEN
      RAISE EXCEPTION 'Invalid contract revision';
    END IF;
  ELSE RAISE EXCEPTION 'Invalid contract transition';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_recall(p_document uuid, p_revision integer, p_sealed jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts;
BEGIN
  SELECT * INTO d FROM public.econtract_drafts x WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision OR d.status NOT IN ('requested','company_signed')
    OR NOT app_econtract_manages(d.area, d.employee_id, d.created_by) THEN RETURN false; END IF;
  INSERT INTO public.econtract_closures (tenant_id,document_id,revision,kind,closed_by,sealed)
    VALUES (d.tenant_id,d.id,d.revision,'recalled',app_user_id(),p_sealed);
  UPDATE public.econtract_drafts x SET status = 'recalled' WHERE x.tenant_id = d.tenant_id AND x.id = d.id;
  RETURN true;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_documents(uuid,text,text,integer,integer);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_documents(p_area text, p_document uuid, p_status text, p_query text, p_limit integer, p_offset integer)
RETURNS TABLE(id uuid, employee_name text, emp_no text, signer_name text, signer_emp_no text, template text, status text, revision integer,
  created_on text, requested_on text, due_on text, overdue boolean, parties_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id, p.person, p.person_no, coalesce(p.company_signer_name, s.name), s.emp_no, p.template, p.shown, p.revision,
    to_char(p.created_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(p.requested_at AT TIME ZONE t.timezone,'YYYY-MM-DD'),
    to_char(p.due_on,'YYYY-MM-DD'), p.shown = 'expired',
    app_econtract_parties(p.employee_id,p.employee_user_id,p.company_signer_id)
  FROM (
    SELECT d.*, r.due_on, r.created_at AS requested_at, app_econtract_shown_status(d.status, r.due_on) AS shown,
      coalesce(x.name, v.external_name) AS person, x.emp_no AS person_no
    FROM public.econtract_drafts d
    JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
    LEFT JOIN public.employees x ON x.tenant_id = d.tenant_id AND x.id = d.employee_id
    LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    WHERE d.tenant_id = app_tenant_id() AND (p_area = '' OR d.area = p_area) AND (p_document IS NULL OR d.id = p_document)
      AND (p_status = '' OR app_econtract_shown_status(d.status, r.due_on) = p_status) AND length(p_query) <= 100
      AND (p_query = '' OR position(p_query in coalesce(x.name, v.external_name)) > 0 OR position(p_query in coalesce(x.emp_no, '')) > 0)
      AND app_econtract_manages(d.area, d.employee_id, d.created_by)
    ORDER BY d.created_at DESC, d.id LIMIT least(greatest(p_limit,0),51) OFFSET greatest(p_offset,0)
  ) p
  JOIN public.tenants t ON t.id = p.tenant_id
  LEFT JOIN public.users u ON u.tenant_id = p.tenant_id AND u.id = p.company_signer_id
  LEFT JOIN public.employees s ON s.tenant_id = u.tenant_id AND s.id = u.employee_id
  ORDER BY p.created_at DESC, p.id
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_completed_role(p_document uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN d.employee_id IS NULL AND d.id = app_econtract_external() THEN 'employee'
    WHEN NOT app_econtract_actor() THEN NULL
    WHEN d.company_signer_id = app_user_id() THEN 'company'
    WHEN d.employee_user_id = app_user_id() THEN 'employee'
    WHEN app_econtract_manages(d.area, d.employee_id, d.created_by) THEN 'hr' END
  FROM public.econtract_drafts d WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND d.status = 'completed'
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_download_history(p_document uuid) RETURNS TABLE(id uuid, email text, downloaded_at timestamptz, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT w.id, coalesce(u.email, '계약 상대방(외부인)'), w.downloaded_at, w.sealed
  FROM public.econtract_drafts d
  JOIN public.econtract_downloads w ON w.tenant_id = d.tenant_id AND w.document_id = d.id
  LEFT JOIN public.users u ON u.tenant_id = w.tenant_id AND u.id = w.user_id
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_manages(d.area, d.employee_id, d.created_by)
  ORDER BY w.downloaded_at DESC, w.id LIMIT 50
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_mail_targets(p_document uuid)
RETURNS TABLE(revision integer, kind text, party text, email text, company text, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.revision, CASE WHEN d.status = 'completed' THEN 'completed' ELSE 'turn' END, p.party, u.email, t.name,
    CASE WHEN p.user_id IS NULL THEN v.sealed END
  FROM public.econtract_drafts d
  JOIN public.tenants t ON t.id = d.tenant_id
  JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  CROSS JOIN LATERAL (VALUES ('company', d.company_signer_id), ('employee', d.employee_user_id)) p(party, user_id)
  LEFT JOIN public.users u ON u.tenant_id = d.tenant_id AND u.id = p.user_id
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document
    AND ((d.employee_id IS NULL AND d.id = app_econtract_external()) OR (app_econtract_actor()
      AND (coalesce(app_user_id() IN (d.company_signer_id, d.employee_user_id), false) OR app_econtract_manages(d.area, d.employee_id, d.created_by))))
    AND CASE WHEN p.user_id IS NULL THEN app_econtract_link_alive(d.id, d.revision) ELSE app_econtract_active_user(u.id) END
    AND (d.status = 'completed' OR (r.due_on >= app_today()
      AND app_econtract_signers_ok(d.employee_id,d.employee_user_id,d.company_signer_id)
      AND (d.status, p.party) IN (('requested','company'),('company_signed','employee'))))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_link_state(p_document uuid) RETURNS TABLE(locked boolean, issued_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT l.failures >= 5, l.issued_at FROM public.econtract_drafts d
  JOIN public.econtract_links l ON l.tenant_id = d.tenant_id AND l.document_id = d.id AND l.revision = d.revision
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_manages(d.area, d.employee_id, d.created_by)
    AND app_econtract_link_alive(d.id, d.revision)
$$;
--> statement-breakpoint
DROP FUNCTION app_econtract_manages(uuid,uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_signers(p_query text)
RETURNS TABLE(user_id uuid, name text, emp_no text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT u.id, e.name, e.emp_no FROM public.users u
  LEFT JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id
  WHERE u.tenant_id = app_tenant_id() AND app_econtract_actor() AND (app_has_role('hr') OR app_econtract_business())
    AND length(btrim(p_query)) BETWEEN 2 AND 254
    AND CASE WHEN u.employee_id IS NULL THEN lower(u.email) = lower(btrim(p_query))
      ELSE e.registered AND (position(btrim(p_query) in e.name) > 0 OR position(btrim(p_query) in e.emp_no) > 0) END
    AND app_econtract_active_user(u.id)
  ORDER BY e.emp_no, u.id LIMIT 21
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_signer(p_user uuid)
RETURNS TABLE(name text, emp_no text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT e.name, e.emp_no FROM public.users u
  LEFT JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id
  WHERE u.tenant_id = app_tenant_id() AND u.id = p_user AND app_econtract_actor() AND (app_has_role('hr') OR app_econtract_business())
    AND app_econtract_active_user(u.id)
$$;
--> statement-breakpoint
-- 서식: 구역마다 쓰는 사람과 고치는 사람이 다르다(V5·Z4).
CREATE FUNCTION app_econtract_template_access(p_area text, p_edit boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT app_econtract_actor() AND CASE p_area WHEN 'business' THEN app_econtract_business(p_edit)
    WHEN 'hr' THEN app_has_role('hr', p_edit) ELSE false END
$$;
--> statement-breakpoint
DROP POLICY hr_read ON econtract_templates;
--> statement-breakpoint
DROP POLICY hr_read ON econtract_template_versions;
--> statement-breakpoint
CREATE POLICY area_only ON econtract_templates AS RESTRICTIVE
  USING (app_econtract_template_access(area, false)) WITH CHECK (app_econtract_template_access(area, true));
--> statement-breakpoint
CREATE POLICY area_only ON econtract_template_versions AS RESTRICTIVE
  USING (EXISTS (SELECT 1 FROM econtract_templates t WHERE t.tenant_id = econtract_template_versions.tenant_id AND t.id = template_id))
  WITH CHECK (EXISTS (SELECT 1 FROM econtract_templates t WHERE t.tenant_id = econtract_template_versions.tenant_id AND t.id = template_id
    AND app_econtract_template_access(t.area, true)));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_econtract_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF OLD.status <> 'active' OR NOT app_econtract_template_access(OLD.area, true)
    OR NEW.revision <> OLD.revision + (CASE WHEN NEW.status = 'active' THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'Invalid contract template transition';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_template_manager();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_may_grant(uuid), check_econtract_business_access(), app_econtract_business(boolean),
  app_econtract_manages(text,uuid,uuid), app_econtract_documents(text,uuid,text,text,integer,integer), app_econtract_template_access(text,boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_may_grant(uuid), app_econtract_business(boolean), app_econtract_manages(text,uuid,uuid),
  app_econtract_documents(text,uuid,text,text,integer,integer), app_econtract_template_access(text,boolean) TO app_user;
