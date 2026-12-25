-- 전자계약 내부 서명(S1~S9)과 고객사 계정 2단계 인증(T1~T7).
-- 2단계 인증을 마친 로그인인지는 세션마다 남긴다.
ALTER TABLE sessions ADD COLUMN second_factor_at timestamptz;
--> statement-breakpoint
CREATE TABLE auth_second_factors (
  user_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  secret jsonb,
  pending jsonb,
  pending_at timestamptz,
  last_counter integer,
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 5),
  locked_until timestamptz,
  enrolled_at timestamptz,
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  CHECK ((pending IS NULL) = (pending_at IS NULL)),
  CHECK ((secret IS NULL) = (enrolled_at IS NULL)),
  CHECK (secret IS NOT NULL OR cardinality(recovery_hashes) = 0)
);
--> statement-breakpoint
ALTER TABLE auth_second_factors ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON auth_second_factors USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
-- 세션·메일 토큰처럼 인증 처리만 읽고 쓴다.
CREATE POLICY actor_required ON auth_second_factors AS RESTRICTIVE USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
REVOKE ALL ON auth_second_factors FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_second_factors TO app_user;
--> statement-breakpoint
-- 세션과 달리 고객사 정리 검사에서 빼지 않는다. 등록한 사람이 있으면 쓰고 있는 회사로 본다.
GRANT SELECT (tenant_id) ON auth_second_factors TO operator_archive_check_owner;
--> statement-breakpoint
-- 만료는 저장하지 않고 기한으로 판정한다. 'cancelled'는 요청 전 초안 취소, 'recalled'는 요청 취소다.
ALTER TABLE econtract_drafts DROP CONSTRAINT econtract_drafts_status_check;
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_status_check
  CHECK (status IN ('draft','cancelled','requested','company_signed','completed','declined','recalled'));
--> statement-breakpoint
CREATE TABLE econtract_signatures (
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL,
  party text NOT NULL CHECK (party IN ('company','employee')),
  signer_id uuid NOT NULL,
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 100000),
  signed_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text,
  PRIMARY KEY (tenant_id,document_id,revision,party),
  FOREIGN KEY (tenant_id,document_id,revision) REFERENCES econtract_requests(tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,signer_id) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE econtract_closures (
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('declined','recalled')),
  closed_by uuid NOT NULL,
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 10000),
  closed_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text,
  PRIMARY KEY (tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,document_id,revision) REFERENCES econtract_requests(tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,closed_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TRIGGER econtract_signature_transaction BEFORE INSERT ON econtract_signatures FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER econtract_closure_transaction BEFORE INSERT ON econtract_closures FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
ALTER TABLE econtract_signatures ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE econtract_closures ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_signatures USING (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_closures USING (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_signatures AS RESTRICTIVE USING (EXISTS (
  SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = econtract_signatures.tenant_id AND d.id = document_id));
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_closures AS RESTRICTIVE USING (EXISTS (
  SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = econtract_closures.tenant_id AND d.id = document_id));
--> statement-breakpoint
-- 앱은 읽기만 한다. 서명과 종료 기록은 아래 함수로만 생긴다.
REVOKE ALL ON econtract_signatures, econtract_closures FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT ON econtract_signatures, econtract_closures TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_signatures, econtract_closures TO operator_archive_check_owner;
--> statement-breakpoint
-- 두 서명자가 지금도 서명할 수 있는 상태인지. 부르는 함수가 권한을 먼저 확인한다.
CREATE FUNCTION app_econtract_signers_ok(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p_employee_user <> p_company_user
    AND app_econtract_active_user(p_employee_user) AND app_econtract_active_user(p_company_user)
    AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_employee_user AND u.employee_id = p_employee)
    AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
      WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_parties(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT app_econtract_hr(p_employee) AND app_econtract_signers_ok(p_employee, p_employee_user, p_company_user)
$$;
--> statement-breakpoint
-- 화면에 보이는 상태. 서명을 기다리다 기한이 지나면 만료다.
CREATE FUNCTION app_econtract_shown_status(p_status text, p_due date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN p_status IN ('requested','company_signed') AND p_due < app_today() THEN 'expired' ELSE p_status END
$$;
--> statement-breakpoint
-- HR이 새 판을 쓸 수 있는 계약: 초안이거나, 거절·요청 취소·만료로 요청이 끝났다.
CREATE FUNCTION app_econtract_editable(p_document uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.econtract_drafts d
    LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_hr(d.employee_id)
      AND app_econtract_shown_status(d.status, r.due_on) IN ('draft','declined','recalled','expired'))
$$;
--> statement-breakpoint
DROP POLICY new_revision ON econtract_revisions;
--> statement-breakpoint
CREATE POLICY new_revision ON econtract_revisions AS RESTRICTIVE FOR INSERT WITH CHECK (
  created_by = app_user_id() AND EXISTS (SELECT 1 FROM econtract_drafts d
    WHERE d.tenant_id = econtract_revisions.tenant_id AND d.id = document_id
      AND econtract_revisions.revision IN (d.revision, d.revision + 1)
      AND app_econtract_editable(d.id)
      AND app_econtract_parties(d.employee_id,d.employee_user_id,d.company_signer_id)));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_econtract_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.status IN ('company_signed','completed') THEN
    -- 서명한 본인의 이번 트랜잭션 서명 기록이 있어야 다음 상태로 간다.
    IF NEW.revision <> OLD.revision OR (OLD.status, NEW.status) NOT IN (('requested','company_signed'),('company_signed','completed'))
      OR NOT app_econtract_actor()
      OR NOT app_econtract_signers_ok(OLD.employee_id,OLD.employee_user_id,OLD.company_signer_id)
      OR NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = OLD.tenant_id AND r.document_id = OLD.id
        AND r.revision = OLD.revision AND r.due_on >= app_today())
      OR NOT EXISTS (SELECT 1 FROM public.econtract_signatures s WHERE s.tenant_id = OLD.tenant_id AND s.document_id = OLD.id
        AND s.revision = OLD.revision AND s.write_transaction_id = txid_current()::text AND s.signer_id = app_user_id()
        AND s.party = CASE WHEN NEW.status = 'company_signed' THEN 'company' ELSE 'employee' END
        AND s.signer_id = CASE WHEN NEW.status = 'company_signed' THEN OLD.company_signer_id ELSE OLD.employee_user_id END) THEN
      RAISE EXCEPTION 'Invalid contract signature';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IN ('declined','recalled') THEN
    IF NEW.revision <> OLD.revision OR OLD.status NOT IN ('requested','company_signed') OR NOT app_econtract_actor()
      OR NOT EXISTS (SELECT 1 FROM public.econtract_closures c WHERE c.tenant_id = OLD.tenant_id AND c.document_id = OLD.id
        AND c.revision = OLD.revision AND c.kind = NEW.status AND c.closed_by = app_user_id()
        AND c.write_transaction_id = txid_current()::text)
      OR (NEW.status = 'recalled' AND NOT app_econtract_hr(OLD.employee_id))
      OR (NEW.status = 'declined' AND app_user_id() IS DISTINCT FROM
        CASE WHEN OLD.status = 'requested' THEN OLD.company_signer_id ELSE OLD.employee_user_id END) THEN
      RAISE EXCEPTION 'Invalid contract closure';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT app_econtract_hr(OLD.employee_id) THEN RAISE EXCEPTION 'Invalid contract transition'; END IF;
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
-- 받은 계약. 회사 서명자는 요청부터, 직원은 회사가 서명한 뒤부터 본다. 끝난 요청은 보이지 않는다.
CREATE FUNCTION app_econtract_received(p_document uuid, p_limit integer, p_offset integer)
RETURNS TABLE(id uuid, employee_name text, template text, status text, revision integer, party text,
  requested_on text, due_on text, turn boolean, signers_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id, e.name, p.template, p.shown, p.revision, p.party,
    to_char(p.requested_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(p.due_on,'YYYY-MM-DD'),
    p.shown = CASE WHEN p.party = 'company' THEN 'requested' ELSE 'company_signed' END,
    p.status = 'completed' OR app_econtract_signers_ok(p.employee_id,p.employee_user_id,p.company_signer_id)
  FROM (
    SELECT d.*, r.due_on, r.created_at AS requested_at, app_econtract_shown_status(d.status, r.due_on) AS shown,
      CASE WHEN d.company_signer_id = app_user_id() THEN 'company' ELSE 'employee' END AS party
    FROM public.econtract_drafts d
    JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    WHERE d.tenant_id = app_tenant_id() AND (p_document IS NULL OR d.id = p_document) AND app_econtract_actor()
      AND ((d.company_signer_id = app_user_id() AND d.status IN ('requested','company_signed','completed'))
        OR (d.employee_user_id = app_user_id() AND d.status IN ('company_signed','completed')))
    ORDER BY r.created_at DESC, d.id LIMIT least(greatest(p_limit,0),51) OFFSET greatest(p_offset,0)
  ) p
  JOIN public.tenants t ON t.id = p.tenant_id
  JOIN public.employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
  ORDER BY p.requested_at DESC, p.id
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_received_content(p_document uuid) RETURNS TABLE(revision integer, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT v.revision, v.sealed FROM app_econtract_received(p_document, 1, 0) x
  JOIN public.econtract_revisions v ON v.tenant_id = app_tenant_id() AND v.document_id = x.id AND v.revision = x.revision
  WHERE p_document IS NOT NULL
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_received_signatures(p_document uuid) RETURNS TABLE(party text, signed_at timestamptz, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT s.party, s.signed_at, s.sealed FROM app_econtract_received(p_document, 1, 0) x
  JOIN public.econtract_signatures s ON s.tenant_id = app_tenant_id() AND s.document_id = x.id AND s.revision = x.revision
  WHERE p_document IS NOT NULL ORDER BY s.signed_at, s.party
$$;
--> statement-breakpoint
-- 지금 로그인한 사람의 차례면 역할을, 아니면 NULL을 돌려준다. 문서를 잠근다.
CREATE FUNCTION app_econtract_turn(p_document uuid, p_revision integer) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts;
BEGIN
  SELECT * INTO d FROM public.econtract_drafts x WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision OR NOT app_econtract_actor()
    OR NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = d.tenant_id AND r.document_id = d.id
      AND r.revision = d.revision AND r.due_on >= app_today()) THEN RETURN NULL; END IF;
  RETURN CASE WHEN d.status = 'requested' AND d.company_signer_id = app_user_id() THEN 'company'
    WHEN d.status = 'company_signed' AND d.employee_user_id = app_user_id() THEN 'employee' END;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_sign(p_document uuid, p_revision integer, p_party text, p_sealed jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF p_party IS NULL OR app_econtract_turn(p_document, p_revision) IS DISTINCT FROM p_party
    OR NOT EXISTS (SELECT 1 FROM public.econtract_drafts d WHERE d.tenant_id = app_tenant_id() AND d.id = p_document
      AND app_econtract_signers_ok(d.employee_id,d.employee_user_id,d.company_signer_id)) THEN RETURN false; END IF;
  INSERT INTO public.econtract_signatures (tenant_id,document_id,revision,party,signer_id,sealed)
    VALUES (app_tenant_id(),p_document,p_revision,p_party,app_user_id(),p_sealed);
  UPDATE public.econtract_drafts d SET status = CASE WHEN p_party = 'company' THEN 'company_signed' ELSE 'completed' END
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_document;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_decline(p_document uuid, p_revision integer, p_sealed jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF app_econtract_turn(p_document, p_revision) IS NULL THEN RETURN false; END IF;
  INSERT INTO public.econtract_closures (tenant_id,document_id,revision,kind,closed_by,sealed)
    VALUES (app_tenant_id(),p_document,p_revision,'declined',app_user_id(),p_sealed);
  UPDATE public.econtract_drafts d SET status = 'declined' WHERE d.tenant_id = app_tenant_id() AND d.id = p_document;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_recall(p_document uuid, p_revision integer, p_sealed jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts;
BEGIN
  SELECT * INTO d FROM public.econtract_drafts x WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision OR d.status NOT IN ('requested','company_signed')
    OR NOT app_econtract_hr(d.employee_id) THEN RETURN false; END IF;
  INSERT INTO public.econtract_closures (tenant_id,document_id,revision,kind,closed_by,sealed)
    VALUES (d.tenant_id,d.id,d.revision,'recalled',app_user_id(),p_sealed);
  UPDATE public.econtract_drafts x SET status = 'recalled' WHERE x.tenant_id = d.tenant_id AND x.id = d.id;
  RETURN true;
END $$;
--> statement-breakpoint
-- 상태를 화면 기준(만료 포함)으로 돌려주고 거른다. 나머지는 0042와 같다.
CREATE OR REPLACE FUNCTION app_econtract_documents(p_document uuid, p_status text, p_query text, p_limit integer, p_offset integer)
RETURNS TABLE(id uuid, employee_name text, emp_no text, signer_name text, signer_emp_no text, template text, status text, revision integer,
  created_on text, requested_on text, due_on text, overdue boolean, parties_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id, e.name, e.emp_no, coalesce(p.company_signer_name, s.name), s.emp_no, p.template, p.shown, p.revision,
    to_char(p.created_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(p.requested_at AT TIME ZONE t.timezone,'YYYY-MM-DD'),
    to_char(p.due_on,'YYYY-MM-DD'), p.shown = 'expired',
    app_econtract_parties(p.employee_id,p.employee_user_id,p.company_signer_id)
  FROM (
    SELECT d.*, r.due_on, r.created_at AS requested_at, app_econtract_shown_status(d.status, r.due_on) AS shown
    FROM public.econtract_drafts d JOIN public.employees x ON x.tenant_id = d.tenant_id AND x.id = d.employee_id
    LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    WHERE d.tenant_id = app_tenant_id() AND (p_document IS NULL OR d.id = p_document)
      AND (p_status = '' OR app_econtract_shown_status(d.status, r.due_on) = p_status) AND length(p_query) <= 100
      AND (p_query = '' OR position(p_query in x.name) > 0 OR position(p_query in x.emp_no) > 0)
      AND app_econtract_hr(d.employee_id)
    ORDER BY d.created_at DESC, d.id LIMIT least(greatest(p_limit,0),51) OFFSET greatest(p_offset,0)
  ) p
  JOIN public.tenants t ON t.id = p.tenant_id
  JOIN public.employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
  LEFT JOIN public.users u ON u.tenant_id = p.tenant_id AND u.id = p.company_signer_id
  LEFT JOIN public.employees s ON s.tenant_id = u.tenant_id AND s.id = u.employee_id
  ORDER BY p.created_at DESC, p.id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_signers_ok(uuid,uuid,uuid), app_econtract_shown_status(text,date), app_econtract_editable(uuid),
  app_econtract_received(uuid,integer,integer), app_econtract_received_content(uuid), app_econtract_received_signatures(uuid),
  app_econtract_turn(uuid,integer), app_econtract_sign(uuid,integer,text,jsonb), app_econtract_decline(uuid,integer,jsonb),
  app_econtract_recall(uuid,integer,jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_editable(uuid), app_econtract_received(uuid,integer,integer), app_econtract_received_content(uuid),
  app_econtract_received_signatures(uuid), app_econtract_sign(uuid,integer,text,jsonb), app_econtract_decline(uuid,integer,jsonb),
  app_econtract_recall(uuid,integer,jsonb) TO app_user;
