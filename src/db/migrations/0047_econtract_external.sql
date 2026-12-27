-- 전자계약 외부인 서명(X1·X3~X5, W1~W9). 외부인은 사원도 계정도 아니다.
-- 외부 계약은 employee_id가 비어 있다. party 'employee'는 회사의 상대방(직원 또는 외부인)을 뜻한다.
ALTER TABLE econtract_drafts ALTER COLUMN employee_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_drafts ALTER COLUMN employee_user_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_counterparty CHECK (
  (employee_id IS NULL) = (employee_user_id IS NULL) AND (batch_id IS NULL OR employee_id IS NOT NULL));
--> statement-breakpoint
-- 목록에 보일 상대방 이름. 이메일·휴대폰·사업자 정보는 암호화한 판 안에만 둔다.
ALTER TABLE econtract_revisions ADD COLUMN external_name text CHECK (length(btrim(external_name)) BETWEEN 1 AND 200);
--> statement-breakpoint
ALTER TABLE econtract_signatures ALTER COLUMN signer_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_signatures ADD CONSTRAINT econtract_signatures_signer CHECK (signer_id IS NOT NULL OR party = 'employee');
--> statement-breakpoint
ALTER TABLE econtract_closures ALTER COLUMN closed_by DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_closures ADD CONSTRAINT econtract_closures_closer CHECK (closed_by IS NOT NULL OR kind = 'declined');
--> statement-breakpoint
ALTER TABLE econtract_documents ALTER COLUMN created_by DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_downloads ALTER COLUMN user_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_deliveries ALTER COLUMN attempted_by DROP NOT NULL;
--> statement-breakpoint
-- 외부인의 링크. 판마다 하나이며 다시 보내면 값을 바꿔 앞 링크를 못 쓰게 한다. 링크와 인증 값은 해시만 둔다.
CREATE TABLE econtract_links (
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 5),
  session_hash text UNIQUE CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  session_until timestamptz,
  issued_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,document_id,revision) REFERENCES econtract_requests(tenant_id,document_id,revision),
  CHECK ((session_hash IS NULL) = (session_until IS NULL)),
  CHECK (failures < 5 OR session_hash IS NULL)
);
--> statement-breakpoint
ALTER TABLE econtract_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_links USING (tenant_id = app_tenant_id());
--> statement-breakpoint
-- 앱은 이 표를 직접 읽거나 쓰지 못한다. 아래 함수로만 다룬다.
REVOKE ALL ON econtract_links FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_links TO operator_archive_check_owner;
--> statement-breakpoint
-- 지금 인증을 마친 외부인이 다루는 계약. app_econtract_enter가 인증을 확인한 뒤에만 정한다.
CREATE FUNCTION app_econtract_external() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN app_is_system() AND app_user_id() IS NULL AND app_module_subscribed('econtract', app_today())
    THEN nullif(current_setting('app.econtract_external', true), '')::uuid END
$$;
--> statement-breakpoint
-- 계약을 관리하는 HR. 외부 계약은 전사 HR 전체와 작성자 본인이다(W1).
CREATE FUNCTION app_econtract_manages(p_employee uuid, p_creator uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN p_employee IS NOT NULL THEN app_econtract_hr(p_employee)
    ELSE app_econtract_actor() AND app_has_role('hr') AND (app_has_role('hr', true) OR coalesce(p_creator = app_user_id(), false)) END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_signers_ok(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT app_econtract_active_user(p_company_user) AND CASE WHEN p_employee IS NULL THEN p_employee_user IS NULL
    ELSE coalesce(p_employee_user <> p_company_user AND app_econtract_active_user(p_employee_user)
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_employee_user AND u.employee_id = p_employee)
      AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
        WHERE s.dimension = 'status' AND s.text_value IN ('active','leave')), false) END
$$;
--> statement-breakpoint
-- 외부 계약의 작성자 범위는 econtract_drafts의 hr_only 정책과 전환 가드가 따로 확인한다.
CREATE OR REPLACE FUNCTION app_econtract_parties(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN p_employee IS NULL THEN app_econtract_actor() AND app_has_role('hr') ELSE app_econtract_hr(p_employee) END
    AND app_econtract_signers_ok(p_employee, p_employee_user, p_company_user)
$$;
--> statement-breakpoint
DROP POLICY hr_only ON econtract_drafts;
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_drafts AS RESTRICTIVE
  USING (app_econtract_manages(employee_id, created_by)) WITH CHECK (app_econtract_manages(employee_id, created_by));
--> statement-breakpoint
-- 외부 계약의 판에만 상대방 이름이 있어야 한다.
CREATE POLICY counterparty_name ON econtract_revisions AS RESTRICTIVE FOR INSERT WITH CHECK (EXISTS (
  SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = econtract_revisions.tenant_id AND d.id = document_id
    AND (d.employee_id IS NULL) = (econtract_revisions.external_name IS NOT NULL)));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_editable(p_document uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.econtract_drafts d
    LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_manages(d.employee_id, d.created_by)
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
      OR (NEW.status = 'recalled' AND NOT app_econtract_manages(OLD.employee_id, OLD.created_by))
      OR (NEW.status = 'declined' AND NOT outside AND app_user_id() IS DISTINCT FROM
        CASE WHEN OLD.status = 'requested' THEN OLD.company_signer_id ELSE OLD.employee_user_id END) THEN
      RAISE EXCEPTION 'Invalid contract closure';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT app_econtract_manages(OLD.employee_id, OLD.created_by) THEN RAISE EXCEPTION 'Invalid contract transition'; END IF;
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
-- 외부인의 처리는 처리한 계정이 비어 있는 감사로 남는다. 0043과 그 점만 다르다.
CREATE OR REPLACE FUNCTION check_econtract_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE expected_action text;
BEGIN
  expected_action := CASE WHEN TG_OP = 'INSERT' THEN 'econtract.create'
    WHEN NEW.status = 'cancelled' THEN 'econtract.cancel'
    WHEN NEW.status = 'requested' THEN 'econtract.request'
    WHEN NEW.status IN ('company_signed','completed') THEN 'econtract.sign'
    WHEN NEW.status = 'declined' THEN 'econtract.decline'
    WHEN NEW.status = 'recalled' THEN 'econtract.recall' ELSE 'econtract.revise' END;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.id
    AND a.actor_user_id IS NOT DISTINCT FROM app_user_id() AND a.action = expected_action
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
CREATE OR REPLACE FUNCTION check_econtract_document_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
    AND a.actor_user_id IS NOT DISTINCT FROM app_user_id() AND a.action = TG_ARGV[0] AND a.write_transaction_id = NEW.write_transaction_id) THEN
    RAISE EXCEPTION 'Contract document audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_received(uuid,integer,integer);
--> statement-breakpoint
-- 받은 계약. 외부인은 인증한 계약 하나만 본다. 나머지는 0043과 같다.
CREATE FUNCTION app_econtract_received(p_document uuid, p_limit integer, p_offset integer)
RETURNS TABLE(id uuid, employee_name text, template text, status text, revision integer, party text,
  requested_on text, due_on text, turn boolean, signers_ok boolean, external boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id, coalesce(e.name, v.external_name), p.template, p.shown, p.revision, p.party,
    to_char(p.requested_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(p.due_on,'YYYY-MM-DD'),
    p.shown = CASE WHEN p.party = 'company' THEN 'requested' ELSE 'company_signed' END,
    p.status = 'completed' OR app_econtract_signers_ok(p.employee_id,p.employee_user_id,p.company_signer_id), p.employee_id IS NULL
  FROM (
    SELECT d.*, r.due_on, r.created_at AS requested_at, app_econtract_shown_status(d.status, r.due_on) AS shown,
      CASE WHEN d.company_signer_id = app_user_id() THEN 'company' ELSE 'employee' END AS party
    FROM public.econtract_drafts d
    JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    WHERE d.tenant_id = app_tenant_id() AND (p_document IS NULL OR d.id = p_document)
      AND ((app_econtract_actor() AND d.company_signer_id = app_user_id() AND d.status IN ('requested','company_signed','completed'))
        OR (app_econtract_actor() AND d.employee_user_id = app_user_id() AND d.status IN ('company_signed','completed'))
        OR (d.employee_id IS NULL AND d.id = app_econtract_external() AND d.status IN ('company_signed','completed')))
    ORDER BY r.created_at DESC, d.id LIMIT least(greatest(p_limit,0),51) OFFSET greatest(p_offset,0)
  ) p
  JOIN public.tenants t ON t.id = p.tenant_id
  JOIN public.econtract_revisions v ON v.tenant_id = p.tenant_id AND v.document_id = p.id AND v.revision = p.revision
  LEFT JOIN public.employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
  ORDER BY p.requested_at DESC, p.id
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_turn(p_document uuid, p_revision integer) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts;
BEGIN
  SELECT * INTO d FROM public.econtract_drafts x WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision
    OR NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = d.tenant_id AND r.document_id = d.id
      AND r.revision = d.revision AND r.due_on >= app_today()) THEN RETURN NULL; END IF;
  IF d.employee_id IS NULL AND d.id = app_econtract_external() THEN
    RETURN CASE WHEN d.status = 'company_signed' THEN 'employee' END;
  END IF;
  IF NOT app_econtract_actor() THEN RETURN NULL; END IF;
  RETURN CASE WHEN d.status = 'requested' AND d.company_signer_id = app_user_id() THEN 'company'
    WHEN d.status = 'company_signed' AND d.employee_user_id = app_user_id() THEN 'employee' END;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_recall(p_document uuid, p_revision integer, p_sealed jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts;
BEGIN
  SELECT * INTO d FROM public.econtract_drafts x WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision OR d.status NOT IN ('requested','company_signed')
    OR NOT app_econtract_manages(d.employee_id, d.created_by) THEN RETURN false; END IF;
  INSERT INTO public.econtract_closures (tenant_id,document_id,revision,kind,closed_by,sealed)
    VALUES (d.tenant_id,d.id,d.revision,'recalled',app_user_id(),p_sealed);
  UPDATE public.econtract_drafts x SET status = 'recalled' WHERE x.tenant_id = d.tenant_id AND x.id = d.id;
  RETURN true;
END $$;
--> statement-breakpoint
-- 외부 계약은 사번이 비어 있다.
CREATE OR REPLACE FUNCTION app_econtract_documents(p_document uuid, p_status text, p_query text, p_limit integer, p_offset integer)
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
    WHERE d.tenant_id = app_tenant_id() AND (p_document IS NULL OR d.id = p_document)
      AND (p_status = '' OR app_econtract_shown_status(d.status, r.due_on) = p_status) AND length(p_query) <= 100
      AND (p_query = '' OR position(p_query in coalesce(x.name, v.external_name)) > 0 OR position(p_query in coalesce(x.emp_no, '')) > 0)
      AND app_econtract_manages(d.employee_id, d.created_by)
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
    WHEN app_econtract_manages(d.employee_id, d.created_by) THEN 'hr' END
  FROM public.econtract_drafts d WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND d.status = 'completed'
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_document_info(p_document uuid) RETURNS TABLE(role text, number text, reason_required boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT r.role, c.number, d.employee_id IS NOT NULL AND app_user_id() <> d.employee_user_id AND app_econtract_hr(d.employee_id)
    AND NOT app_econtract_active_user(d.employee_user_id)
  FROM (SELECT app_econtract_completed_role(p_document) AS role) r
  JOIN public.econtract_drafts d ON d.tenant_id = app_tenant_id() AND d.id = p_document
  LEFT JOIN public.econtract_documents c ON c.tenant_id = d.tenant_id AND c.document_id = d.id
  WHERE r.role IS NOT NULL
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_download_history(p_document uuid) RETURNS TABLE(id uuid, email text, downloaded_at timestamptz, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT w.id, coalesce(u.email, '계약 상대방(외부인)'), w.downloaded_at, w.sealed
  FROM public.econtract_drafts d
  JOIN public.econtract_downloads w ON w.tenant_id = d.tenant_id AND w.document_id = d.id
  LEFT JOIN public.users u ON u.tenant_id = w.tenant_id AND u.id = w.user_id
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_manages(d.employee_id, d.created_by)
  ORDER BY w.downloaded_at DESC, w.id LIMIT 50
$$;
--> statement-breakpoint
-- 외부인이 받은 사본은 계정 대신 상대방으로 표시한다. 나머지는 0044와 같다.
CREATE OR REPLACE FUNCTION app_econtract_verify(p_hash text) RETURNS TABLE(document_id uuid, number text, role text, copied_at text, copied_by text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT c.document_id, c.number, r.role, to_char(h.at AT TIME ZONE t.timezone,'YYYY-MM-DD HH24:MI:SS'),
    CASE WHEN r.role = 'hr' OR h.user_id = app_user_id() THEN coalesce(u.email, CASE WHEN h.at IS NOT NULL THEN '계약 상대방(외부인)' END) END
  FROM (
    SELECT x.document_id, NULL::uuid AS user_id, NULL::timestamptz AS at FROM public.econtract_documents x
      WHERE x.tenant_id = app_tenant_id() AND x.pdf_hash = p_hash
    UNION ALL
    SELECT y.document_id, y.user_id, y.downloaded_at FROM public.econtract_downloads y
      WHERE y.tenant_id = app_tenant_id() AND y.copy_hash = p_hash
  ) h
  JOIN public.econtract_documents c ON c.tenant_id = app_tenant_id() AND c.document_id = h.document_id
  JOIN public.tenants t ON t.id = c.tenant_id
  CROSS JOIN LATERAL (SELECT app_econtract_completed_role(h.document_id) AS role) r
  LEFT JOIN public.users u ON u.tenant_id = c.tenant_id AND u.id = h.user_id
  WHERE r.role IS NOT NULL LIMIT 1
$$;
--> statement-breakpoint
-- 외부인이 링크를 쓸 수 있는 때: 회사가 서명한 뒤 기한까지, 완료한 뒤 30일 동안(X4·X5).
CREATE FUNCTION app_econtract_link_alive(p_document uuid, p_revision integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.econtract_drafts d
    JOIN public.tenants t ON t.id = d.tenant_id
    JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    LEFT JOIN public.econtract_signatures s ON s.tenant_id = d.tenant_id AND s.document_id = d.id AND s.revision = d.revision AND s.party = 'employee'
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND d.revision = p_revision AND d.employee_id IS NULL
      AND CASE d.status WHEN 'company_signed' THEN r.due_on >= app_today()
        WHEN 'completed' THEN (s.signed_at AT TIME ZONE t.timezone)::date + 30 >= app_today() ELSE false END)
$$;
--> statement-breakpoint
DROP FUNCTION app_econtract_mail_targets(uuid);
--> statement-breakpoint
-- 외부인의 이메일은 암호화한 판 안에 있어 sealed로 준다. 서버가 풀어서 보내는 데만 쓴다. 나머지는 0044와 같다.
CREATE FUNCTION app_econtract_mail_targets(p_document uuid)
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
      AND (coalesce(app_user_id() IN (d.company_signer_id, d.employee_user_id), false) OR app_econtract_manages(d.employee_id, d.created_by))))
    AND CASE WHEN p.user_id IS NULL THEN app_econtract_link_alive(d.id, d.revision) ELSE app_econtract_active_user(u.id) END
    AND (d.status = 'completed' OR (r.due_on >= app_today()
      AND app_econtract_signers_ok(d.employee_id,d.employee_user_id,d.company_signer_id)
      AND (d.status, p.party) IN (('requested','company'),('company_signed','employee'))))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_finish_delivery(p_id uuid, p_status text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.econtract_deliveries d SET status = p_status
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_id AND d.attempted_by IS NOT DISTINCT FROM app_user_id() AND d.status = 'pending'
      AND (app_user_id() IS NOT NULL OR d.document_id = app_econtract_external()) AND p_status IN ('mocked','sent','failed');
  RETURN FOUND;
END $$;
--> statement-breakpoint
-- 링크를 새로 만든다. 앞 링크는 못 쓴다. 외부인이 방금 서명을 마친 때만 인증을 이어 가고, 그 밖에는 다시 인증한다.
CREATE FUNCTION app_econtract_issue_link(p_document uuid, p_hash text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_revision integer; own boolean := coalesce(app_econtract_external() = p_document, false);
BEGIN
  SELECT t.revision INTO v_revision FROM app_econtract_mail_targets(p_document) t WHERE t.party = 'employee' AND t.sealed IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.econtract_links AS l (tenant_id,document_id,revision,token_hash) VALUES (app_tenant_id(),p_document,v_revision,p_hash)
    ON CONFLICT (tenant_id,document_id,revision) DO UPDATE SET token_hash = excluded.token_hash, failures = 0, issued_at = now(),
      session_hash = CASE WHEN own THEN l.session_hash END, session_until = CASE WHEN own THEN l.session_until END;
  RETURN true;
END $$;
--> statement-breakpoint
-- 로그인 전이라 고객사를 모른다. 링크나 인증 값의 해시로 고객사만 찾는다.
CREATE FUNCTION app_econtract_link_tenant(p_hash text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT l.tenant_id FROM public.econtract_links l JOIN public.tenants t ON t.id = l.tenant_id
  WHERE t.archived_at IS NULL AND (l.token_hash = p_hash OR l.session_hash = p_hash)
$$;
--> statement-breakpoint
-- 링크를 연 화면에 필요한 것. 내용은 서버가 풀어 회사명·서식 이름만 보여 주고 이름·휴대폰을 비교한다. 행을 잠가 시도를 차례로 센다.
CREATE FUNCTION app_econtract_open_link(p_hash text)
RETURNS TABLE(document_id uuid, revision integer, company text, sealed jsonb, locked boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT l.document_id, l.revision, t.name, v.sealed, l.failures >= 5
  FROM public.econtract_links l
  JOIN public.tenants t ON t.id = l.tenant_id
  JOIN public.econtract_revisions v ON v.tenant_id = l.tenant_id AND v.document_id = l.document_id AND v.revision = l.revision
  WHERE l.tenant_id = app_tenant_id() AND l.token_hash = p_hash AND app_is_system() AND app_user_id() IS NULL
    AND app_module_subscribed('econtract', app_today()) AND app_econtract_link_alive(l.document_id, l.revision)
  FOR UPDATE OF l
$$;
--> statement-breakpoint
-- 본인 확인 결과. 맞으면 인증 값을 저장하고, 틀리면 횟수를 센다. 5번이면 인증도 끝난다(W5).
CREATE FUNCTION app_econtract_link_result(p_document uuid, p_revision integer, p_session text, p_until timestamptz) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v integer;
BEGIN
  IF NOT app_is_system() OR app_user_id() IS NOT NULL THEN RETURN NULL; END IF;
  UPDATE public.econtract_links l SET
      failures = CASE WHEN p_session IS NULL THEN l.failures + 1 ELSE 0 END,
      session_hash = CASE WHEN p_session IS NOT NULL THEN p_session WHEN l.failures < 4 THEN l.session_hash END,
      session_until = CASE WHEN p_session IS NOT NULL THEN p_until WHEN l.failures < 4 THEN l.session_until END
    WHERE l.tenant_id = app_tenant_id() AND l.document_id = p_document AND l.revision = p_revision AND l.failures < 5
    RETURNING l.failures INTO v;
  RETURN v;
END $$;
--> statement-breakpoint
-- 인증을 마친 외부인으로 들어간다. 이 트랜잭션에서 그 계약 하나만 볼 수 있다.
CREATE FUNCTION app_econtract_enter(p_session text, p_now timestamptz) RETURNS TABLE(document_id uuid, revision integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l public.econtract_links;
BEGIN
  IF NOT app_is_system() OR app_user_id() IS NOT NULL THEN RETURN; END IF;
  SELECT * INTO l FROM public.econtract_links x WHERE x.tenant_id = app_tenant_id() AND x.session_hash = p_session
    AND x.session_until > p_now AND x.failures < 5 AND app_econtract_link_alive(x.document_id, x.revision);
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('app.econtract_external', l.document_id::text, true);
  RETURN QUERY SELECT l.document_id, l.revision;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_leave() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.econtract_links l SET session_hash = NULL, session_until = NULL
    WHERE l.tenant_id = app_tenant_id() AND l.document_id = app_econtract_external();
  RETURN FOUND;
END $$;
--> statement-breakpoint
-- HR 화면에 보일 링크 상태. 링크 값은 주지 않는다.
CREATE FUNCTION app_econtract_link_state(p_document uuid) RETURNS TABLE(locked boolean, issued_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT l.failures >= 5, l.issued_at FROM public.econtract_drafts d
  JOIN public.econtract_links l ON l.tenant_id = d.tenant_id AND l.document_id = d.id AND l.revision = d.revision
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_manages(d.employee_id, d.created_by)
    AND app_econtract_link_alive(d.id, d.revision)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_external(), app_econtract_manages(uuid,uuid), app_econtract_received(uuid,integer,integer),
  app_econtract_link_alive(uuid,integer), app_econtract_mail_targets(uuid), app_econtract_issue_link(uuid,text), app_econtract_link_tenant(text),
  app_econtract_open_link(text), app_econtract_link_result(uuid,integer,text,timestamptz), app_econtract_enter(text,timestamptz),
  app_econtract_leave(), app_econtract_link_state(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_manages(uuid,uuid), app_econtract_received(uuid,integer,integer),
  app_econtract_mail_targets(uuid), app_econtract_issue_link(uuid,text), app_econtract_link_tenant(text),
  app_econtract_open_link(text), app_econtract_link_result(uuid,integer,text,timestamptz), app_econtract_enter(text,timestamptz),
  app_econtract_leave(), app_econtract_link_state(uuid) TO app_user;
