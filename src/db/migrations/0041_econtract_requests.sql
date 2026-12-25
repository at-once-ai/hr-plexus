-- 1-8b PR1: 서명 요청. 요청하면 판·당사자·기한을 고정한다. 서명/거절/취소/만료 전환은 다음 PR에서 연다.
ALTER TABLE econtract_drafts DROP CONSTRAINT econtract_drafts_status_check;
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_status_check CHECK (status IN ('draft','cancelled','requested'));
--> statement-breakpoint
-- 회사 서명자를 이름으로 확인할 수 있도록 사원과 연결된 계정만 허용한다.
CREATE OR REPLACE FUNCTION app_econtract_parties(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT app_econtract_hr(p_employee) AND p_employee_user <> p_company_user
    AND app_econtract_active_user(p_employee_user) AND app_econtract_active_user(p_company_user)
    AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_employee_user AND u.employee_id = p_employee)
    AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_company_user AND u.employee_id IS NOT NULL)
    AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
      WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))
$$;
--> statement-breakpoint
CREATE TABLE econtract_requests (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
  document_id uuid NOT NULL,
  revision integer NOT NULL,
  due_on date NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text,
  PRIMARY KEY (tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,document_id,revision) REFERENCES econtract_revisions(tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TRIGGER econtract_request_transaction BEFORE INSERT ON econtract_requests
  FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
ALTER TABLE econtract_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_requests USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_requests AS RESTRICTIVE USING (EXISTS (
  SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = econtract_requests.tenant_id AND d.id = document_id));
--> statement-breakpoint
CREATE POLICY new_request ON econtract_requests AS RESTRICTIVE FOR INSERT WITH CHECK (
  created_by = app_user_id() AND created_at = now() AND due_on BETWEEN app_today() + 1 AND app_today() + 30
  AND EXISTS (SELECT 1 FROM econtract_drafts d
    WHERE d.tenant_id = econtract_requests.tenant_id AND d.id = document_id AND d.status = 'draft'
      AND d.revision = econtract_requests.revision
      AND app_econtract_parties(d.employee_id,d.employee_user_id,d.company_signer_id)));
--> statement-breakpoint
REVOKE ALL ON econtract_requests FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON econtract_requests TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_requests TO operator_archive_check_owner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_econtract_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF OLD.status <> 'draft' OR NOT app_econtract_hr(OLD.employee_id) THEN
    RAISE EXCEPTION 'Invalid contract transition';
  END IF;
  IF NEW.status = 'cancelled' THEN
    IF NEW.revision <> OLD.revision THEN RAISE EXCEPTION 'Invalid contract revision'; END IF;
  ELSIF NEW.status = 'requested' THEN
    IF NEW.revision <> OLD.revision OR NOT app_econtract_parties(OLD.employee_id,OLD.employee_user_id,OLD.company_signer_id) THEN
      RAISE EXCEPTION 'Invalid contract request';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = NEW.tenant_id AND r.document_id = NEW.id
      AND r.revision = NEW.revision AND r.created_by = app_user_id() AND r.write_transaction_id = txid_current()::text) THEN
      RAISE EXCEPTION 'Contract request required';
    END IF;
  ELSIF NEW.status = 'draft' THEN
    IF NEW.revision <> OLD.revision + 1 OR NOT app_econtract_parties(OLD.employee_id,OLD.employee_user_id,OLD.company_signer_id) THEN
      RAISE EXCEPTION 'Invalid contract revision';
    END IF;
  ELSE RAISE EXCEPTION 'Invalid contract transition';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_econtract_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE expected_action text;
BEGIN
  expected_action := CASE WHEN TG_OP = 'INSERT' THEN 'econtract.create'
    WHEN NEW.status = 'cancelled' THEN 'econtract.cancel'
    WHEN NEW.status = 'requested' THEN 'econtract.request' ELSE 'econtract.revise' END;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.id
    AND a.actor_user_id = app_user_id() AND a.action = expected_action
    AND a.detail->>'revision' = NEW.revision::text AND a.write_transaction_id = txid_current()::text) THEN
    RAISE EXCEPTION 'Contract audit required';
  END IF;
  IF NEW.status = 'draft' AND NOT EXISTS (SELECT 1 FROM public.econtract_revisions v
    WHERE v.tenant_id = NEW.tenant_id AND v.document_id = NEW.id AND v.revision = NEW.revision
      AND v.created_by = app_user_id() AND v.write_transaction_id = txid_current()::text) THEN
    RAISE EXCEPTION 'Contract revision required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- 요청 기록만 남고 문서가 초안으로 남는 커밋을 막는다.
CREATE FUNCTION check_econtract_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.econtract_drafts d WHERE d.tenant_id = NEW.tenant_id
    AND d.id = NEW.document_id AND d.revision = NEW.revision AND d.status = 'requested')
    OR NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
      AND a.actor_user_id = NEW.created_by AND a.action = 'econtract.request'
      AND a.detail->>'revision' = NEW.revision::text AND a.detail->>'dueOn' = to_char(NEW.due_on,'YYYY-MM-DD')
      AND a.write_transaction_id = NEW.write_transaction_id) THEN
    RAISE EXCEPTION 'Contract request state and audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_request_check AFTER INSERT ON econtract_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_request();
--> statement-breakpoint
-- HR 목록과 상세 머리글. 계약 본문·이메일·계정 ID는 돌려주지 않는다. 날짜는 회사 시간 기준이다.
CREATE FUNCTION app_econtract_documents(p_document uuid, p_status text, p_query text, p_limit integer, p_offset integer)
RETURNS TABLE(id uuid, employee_name text, emp_no text, signer_name text, signer_emp_no text, status text, revision integer,
  created_on text, requested_on text, due_on text, overdue boolean, parties_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id, e.name, e.emp_no, s.name, s.emp_no, p.status, p.revision,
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
-- 계약 대상: HR 현재 범위의 재직·휴직자. 쓸 수 있는 계정이 없으면 user_id가 비어 있다.
CREATE FUNCTION app_econtract_employees(p_query text, p_limit integer)
RETURNS TABLE(id uuid, name text, emp_no text, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT e.id, e.name, e.emp_no, (SELECT u.id FROM public.users u
    WHERE u.tenant_id = e.tenant_id AND u.employee_id = e.id AND app_econtract_active_user(u.id))
  FROM public.employees e
  WHERE e.tenant_id = app_tenant_id() AND length(p_query) <= 100
    AND (p_query = '' OR position(p_query in e.name) > 0 OR position(p_query in e.emp_no) > 0)
    AND app_econtract_hr(e.id) AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), e.id) s
      WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))
  ORDER BY e.emp_no, e.id LIMIT least(greatest(p_limit,0),51)
$$;
--> statement-breakpoint
-- 회사 서명자는 HR 범위 밖일 수 있어 두 글자 이상 검색한 사람의 이름과 사번만 돌려준다.
CREATE FUNCTION app_econtract_signers(p_query text)
RETURNS TABLE(user_id uuid, name text, emp_no text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT u.id, e.name, e.emp_no FROM public.users u
  JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id AND e.registered
  WHERE u.tenant_id = app_tenant_id() AND app_econtract_actor() AND app_has_role('hr')
    AND length(btrim(p_query)) BETWEEN 2 AND 100
    AND (position(btrim(p_query) in e.name) > 0 OR position(btrim(p_query) in e.emp_no) > 0)
    AND app_econtract_active_user(u.id)
  ORDER BY e.emp_no, e.id LIMIT 21
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION check_econtract_request(), app_econtract_documents(uuid,text,text,integer,integer), app_econtract_employees(text,integer), app_econtract_signers(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_documents(uuid,text,text,integer,integer), app_econtract_employees(text,integer), app_econtract_signers(text) TO app_user;
