-- 비밀유지서약서·동의서 서식과 직원 단독 서명(C1~C6).
-- 직원 단독 서명 문서는 company_signer_id가 비어 있으며, 요청 시 바로 company_signed(직원 서명 대기)로 넘어간다.
CREATE FUNCTION app_econtract_is_solo(p_template text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p_template ~ '^(nda-pledge|privacy-consent|performance-db-consent)-v[0-9]$'
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_is_consent(p_template text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p_template ~ '^(privacy-consent|performance-db-consent)-v[0-9]$'
$$;
--> statement-breakpoint
ALTER TABLE econtract_drafts ALTER COLUMN company_signer_id DROP NOT NULL;
--> statement-breakpoint
-- 동의서 완료 시 직원의 동의·미동의 선택(C4). 서약서와 계약서, 완료 전 문서는 항상 비어 있다.
ALTER TABLE econtract_drafts ADD COLUMN consent_choice text CHECK (consent_choice IN ('agreed','declined'));
--> statement-breakpoint
-- 직원 단독 서명 문서는 회사 서명자가 없고(외부인 불가), 일반 계약서는 회사 서명자가 꼭 있어야 한다.
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_solo CHECK (
  app_econtract_is_solo(template) = (company_signer_id IS NULL)
  AND (NOT app_econtract_is_solo(template) OR (employee_id IS NOT NULL AND employee_user_id IS NOT NULL AND company_signer_name IS NULL))
);
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_consent_choice CHECK (
  (status = 'completed' AND app_econtract_is_consent(template)) = (consent_choice IS NOT NULL)
);
--> statement-breakpoint
-- 일괄 등록 묶음도 직원 단독 서명 문서(C6)에서는 회사 서명자 없이 바로 직원에게 보낸다.
ALTER TABLE econtract_batches ALTER COLUMN company_signer_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_batches ADD CONSTRAINT econtract_batches_solo CHECK (
  app_econtract_is_solo(template) = (company_signer_id IS NULL)
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_econtract_signer_name() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'Contract signer name mismatch';
  END IF;
  IF NEW.company_signer_id IS NULL THEN
    IF NEW.company_signer_name IS NOT NULL THEN
      RAISE EXCEPTION 'Contract signer name mismatch';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.company_signer_name IS NULL) IS DISTINCT FROM EXISTS (SELECT 1 FROM public.users u
    WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.company_signer_id AND u.employee_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Contract signer name mismatch';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_econtract_signers_ok(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE
    WHEN p_company_user IS NULL THEN
      p_employee IS NOT NULL AND p_employee_user IS NOT NULL
      AND app_econtract_active_user(p_employee_user)
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_employee_user AND u.employee_id = p_employee)
      AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
        WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))
    ELSE
      app_econtract_active_user(p_company_user) AND CASE WHEN p_employee IS NULL THEN p_employee_user IS NULL
        ELSE coalesce(p_employee_user <> p_company_user AND app_econtract_active_user(p_employee_user)
          AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_employee_user AND u.employee_id = p_employee)
          AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
            WHERE s.dimension = 'status' AND s.text_value IN ('active','leave')), false) END
  END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_econtract_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  outside boolean := OLD.employee_id IS NULL AND coalesce(app_econtract_external() = OLD.id, false);
  solo boolean := OLD.company_signer_id IS NULL;
BEGIN
  -- 1) 직원 단독 서명 문서의 서명 요청(draft -> company_signed, C2)
  IF solo AND OLD.status = 'draft' AND NEW.status = 'company_signed' THEN
    IF NOT app_econtract_manages(OLD.area, OLD.employee_id, OLD.created_by)
      OR NEW.revision <> OLD.revision
      OR NEW.consent_choice IS NOT NULL
      OR NOT app_econtract_parties(OLD.employee_id, OLD.employee_user_id, OLD.company_signer_id) THEN
      RAISE EXCEPTION 'Invalid contract request';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = NEW.tenant_id AND r.document_id = NEW.id
      AND r.revision = NEW.revision AND r.created_by = app_user_id() AND r.write_transaction_id = txid_current()::text) THEN
      RAISE EXCEPTION 'Contract request required';
    END IF;
    RETURN NEW;
  END IF;
  -- 2) 서명(requested -> company_signed 또는 company_signed -> completed)
  IF NEW.status IN ('company_signed','completed') THEN
    IF NEW.revision <> OLD.revision
      OR (OLD.status, NEW.status) NOT IN (('requested','company_signed'),('company_signed','completed'))
      OR (NEW.status = 'company_signed' AND solo)
      OR NOT (app_econtract_actor() OR (outside AND NEW.status = 'completed'))
      OR NOT app_econtract_signers_ok(OLD.employee_id, OLD.employee_user_id, OLD.company_signer_id)
      OR NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = OLD.tenant_id AND r.document_id = OLD.id
        AND r.revision = OLD.revision AND r.due_on >= app_today())
      OR NOT EXISTS (SELECT 1 FROM public.econtract_signatures s WHERE s.tenant_id = OLD.tenant_id AND s.document_id = OLD.id
        AND s.revision = OLD.revision AND s.write_transaction_id = txid_current()::text
        AND s.party = CASE WHEN NEW.status = 'company_signed' THEN 'company' ELSE 'employee' END
        AND CASE WHEN NEW.status = 'company_signed' THEN s.signer_id = app_user_id() AND s.signer_id = OLD.company_signer_id
          WHEN OLD.employee_id IS NULL THEN outside AND s.signer_id IS NULL
          ELSE s.signer_id = app_user_id() AND s.signer_id = OLD.employee_user_id END)
      OR (NEW.status = 'completed' AND app_econtract_is_consent(OLD.template) AND NEW.consent_choice IS NULL)
      OR (NOT (NEW.status = 'completed' AND app_econtract_is_consent(OLD.template)) AND NEW.consent_choice IS NOT NULL) THEN
      RAISE EXCEPTION 'Invalid contract signature';
    END IF;
    RETURN NEW;
  END IF;
  -- 3) 거절·요청 취소
  IF NEW.status IN ('declined','recalled') THEN
    IF NEW.revision <> OLD.revision OR OLD.status NOT IN ('requested','company_signed') OR NEW.consent_choice IS NOT NULL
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
  -- 4) 관리자의 초안 취소·요청·새 판
  IF NOT app_econtract_manages(OLD.area, OLD.employee_id, OLD.created_by) OR NEW.consent_choice IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid contract transition';
  END IF;
  IF NEW.status = 'cancelled' THEN
    IF OLD.status <> 'draft' OR NEW.revision <> OLD.revision THEN RAISE EXCEPTION 'Invalid contract revision'; END IF;
  ELSIF NEW.status = 'requested' THEN
    IF solo OR OLD.status <> 'draft' OR NEW.revision <> OLD.revision
      OR NOT app_econtract_parties(OLD.employee_id, OLD.employee_user_id, OLD.company_signer_id) THEN
      RAISE EXCEPTION 'Invalid contract request';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.econtract_requests r WHERE r.tenant_id = NEW.tenant_id AND r.document_id = NEW.id
      AND r.revision = NEW.revision AND r.created_by = app_user_id() AND r.write_transaction_id = txid_current()::text) THEN
      RAISE EXCEPTION 'Contract request required';
    END IF;
  ELSIF NEW.status = 'draft' THEN
    IF NOT app_econtract_editable(OLD.id) OR NEW.revision <> OLD.revision + 1
      OR NOT app_econtract_parties(OLD.employee_id, OLD.employee_user_id, OLD.company_signer_id) THEN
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
    WHEN NEW.status = 'requested' OR (TG_OP = 'UPDATE' AND OLD.status = 'draft' AND NEW.status = 'company_signed' AND NEW.company_signer_id IS NULL) THEN 'econtract.request'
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
-- 요청 기록 검사는 단독 서명 서식의 초기 요청 상태(company_signed)도 허용한다.
CREATE OR REPLACE FUNCTION check_econtract_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.econtract_drafts d WHERE d.tenant_id = NEW.tenant_id
    AND d.id = NEW.document_id AND d.revision = NEW.revision
    AND ((public.app_econtract_is_solo(d.template) AND d.status = 'company_signed')
      OR (NOT public.app_econtract_is_solo(d.template) AND d.status = 'requested')))
    OR NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
      AND a.actor_user_id = NEW.created_by AND a.action = 'econtract.request'
      AND a.detail->>'revision' = NEW.revision::text AND a.detail->>'dueOn' = to_char(NEW.due_on,'YYYY-MM-DD')
      AND a.write_transaction_id = NEW.write_transaction_id) THEN
    RAISE EXCEPTION 'Contract request state and audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION check_econtract_request() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_econtract_batch_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.econtract_batches b WHERE b.tenant_id = NEW.tenant_id AND b.tenant_id = app_tenant_id()
    AND b.id = NEW.batch_id AND b.created_by = NEW.created_by
    AND b.company_signer_id IS NOT DISTINCT FROM NEW.company_signer_id
    AND b.template = NEW.template AND b.write_transaction_id = txid_current()::text
    AND (SELECT count(*) FROM public.econtract_drafts d WHERE d.tenant_id = b.tenant_id AND d.batch_id = b.id) < b.size) THEN
    RAISE EXCEPTION 'Invalid contract batch member';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_econtract_batch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE expected_status text := CASE WHEN NEW.company_signer_id IS NULL THEN 'company_signed' ELSE 'requested' END;
BEGIN
  IF (SELECT count(*) FROM public.econtract_drafts d WHERE d.tenant_id = NEW.tenant_id AND d.batch_id = NEW.id) <> NEW.size
    OR (SELECT count(*) FROM public.econtract_drafts d
      JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
      WHERE d.tenant_id = NEW.tenant_id AND d.batch_id = NEW.id AND d.status = expected_status AND d.revision = 1
        AND r.due_on = NEW.due_on) <> NEW.size THEN
    RAISE EXCEPTION 'Contract batch incomplete';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.id
    AND a.actor_user_id = app_user_id() AND a.action = 'econtract.batch.create' AND a.write_transaction_id = NEW.write_transaction_id) THEN
    RAISE EXCEPTION 'Contract batch audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_sign(uuid,integer,text,jsonb);
--> statement-breakpoint
CREATE FUNCTION app_econtract_sign(
  p_document uuid, p_revision integer, p_party text, p_sealed jsonb, p_consent_choice text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF p_consent_choice IS NOT NULL AND p_consent_choice NOT IN ('agreed','declined') THEN RETURN false; END IF;
  IF p_party IS NULL OR app_econtract_turn(p_document, p_revision) IS DISTINCT FROM p_party
    OR NOT EXISTS (SELECT 1 FROM public.econtract_drafts d WHERE d.tenant_id = app_tenant_id() AND d.id = p_document
      AND app_econtract_signers_ok(d.employee_id, d.employee_user_id, d.company_signer_id)
      AND (p_party = 'employee' AND public.app_econtract_is_consent(d.template)) = (p_consent_choice IS NOT NULL)) THEN
    RETURN false;
  END IF;
  INSERT INTO public.econtract_signatures (tenant_id,document_id,revision,party,signer_id,sealed)
    VALUES (app_tenant_id(),p_document,p_revision,p_party,app_user_id(),p_sealed);
  UPDATE public.econtract_drafts d SET
      status = CASE WHEN p_party = 'company' THEN 'company_signed' ELSE 'completed' END,
      consent_choice = CASE WHEN p_party = 'employee' THEN p_consent_choice ELSE NULL END
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_document;
  RETURN true;
END $$;
--> statement-breakpoint
-- 직원 단독 서명 문서는 회사 서명이 비어 있다(LEFT JOIN).
CREATE OR REPLACE FUNCTION app_econtract_document_source(p_document uuid)
RETURNS TABLE(revision integer, content jsonb, completed_on text, company_signature jsonb, company_at text, employee_signature jsonb, employee_at text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.revision, v.sealed, to_char(e.signed_at AT TIME ZONE t.timezone,'YYYYMMDD'),
    c.sealed, CASE WHEN c.signed_at IS NOT NULL THEN to_char(c.signed_at AT TIME ZONE t.timezone,'YYYY-MM-DD HH24:MI:SS') END,
    e.sealed, to_char(e.signed_at AT TIME ZONE t.timezone,'YYYY-MM-DD HH24:MI:SS')
  FROM public.econtract_drafts d
  JOIN public.tenants t ON t.id = d.tenant_id
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  LEFT JOIN public.econtract_signatures c ON c.tenant_id = d.tenant_id AND c.document_id = d.id AND c.revision = d.revision AND c.party = 'company'
  JOIN public.econtract_signatures e ON e.tenant_id = d.tenant_id AND e.document_id = d.id AND e.revision = d.revision AND e.party = 'employee'
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_completed_role(d.id) IS NOT NULL
    AND (d.company_signer_id IS NULL OR c.document_id IS NOT NULL)
$$;
--> statement-breakpoint
-- 직원 단독 서명 문서에서는 회사 서명자 행을 만들지 않고, 외부인 여부는 employee_id IS NULL로만 판정한다.
CREATE OR REPLACE FUNCTION app_econtract_mail_targets(p_document uuid)
RETURNS TABLE(revision integer, kind text, party text, email text, company text, sealed jsonb, active boolean, external boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.revision, CASE WHEN d.status = 'completed' THEN 'completed' ELSE 'turn' END, p.party, u.email, t.name,
    CASE WHEN (p.party = 'employee' AND d.employee_id IS NULL) OR (d.status = 'completed' AND p.party = 'employee') THEN v.sealed END,
    (p.party = 'employee' AND d.employee_id IS NULL) OR app_econtract_active_user(u.id),
    (p.party = 'employee' AND d.employee_id IS NULL)
  FROM public.econtract_drafts d
  JOIN public.tenants t ON t.id = d.tenant_id
  JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  CROSS JOIN LATERAL (VALUES ('company', d.company_signer_id), ('employee', d.employee_user_id)) p(party, user_id)
  LEFT JOIN public.users u ON u.tenant_id = d.tenant_id AND u.id = p.user_id
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document
    AND (p.party = 'employee' OR d.company_signer_id IS NOT NULL)
    AND ((d.employee_id IS NULL AND d.id = app_econtract_external()) OR (app_econtract_actor()
      AND (coalesce(app_user_id() = d.company_signer_id, false) OR coalesce(app_user_id() = d.employee_user_id, false)
        OR app_econtract_manages(d.area, d.employee_id, d.created_by))))
    AND CASE WHEN p.party = 'employee' AND d.employee_id IS NULL THEN app_econtract_link_alive(d.id, d.revision)
      ELSE app_econtract_active_user(u.id) OR (d.status = 'completed' AND p.party = 'employee') END
    AND (d.status = 'completed' OR (r.due_on >= app_today()
      AND app_econtract_signers_ok(d.employee_id, d.employee_user_id, d.company_signer_id)
      AND (d.status, p.party) IN (('requested','company'),('company_signed','employee'))))
$$;
--> statement-breakpoint
DROP FUNCTION app_econtract_documents(text,uuid,text,text,integer,integer);
--> statement-breakpoint
CREATE FUNCTION app_econtract_documents(p_area text, p_document uuid, p_status text, p_query text, p_limit integer, p_offset integer)
RETURNS TABLE(id uuid, employee_name text, emp_no text, signer_name text, signer_emp_no text, template text, status text, revision integer,
  created_on text, requested_on text, due_on text, overdue boolean, parties_ok boolean, consent_choice text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id, p.person, p.person_no, coalesce(p.company_signer_name, s.name), s.emp_no, p.template, p.shown, p.revision,
    to_char(p.created_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(p.requested_at AT TIME ZONE t.timezone,'YYYY-MM-DD'),
    to_char(p.due_on,'YYYY-MM-DD'), p.shown = 'expired',
    app_econtract_parties(p.employee_id,p.employee_user_id,p.company_signer_id), p.consent_choice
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
REVOKE ALL ON FUNCTION app_econtract_is_solo(text), app_econtract_is_consent(text),
  app_econtract_sign(uuid,integer,text,jsonb,text), app_econtract_documents(text,uuid,text,text,integer,integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_is_solo(text), app_econtract_is_consent(text),
  app_econtract_sign(uuid,integer,text,jsonb,text), app_econtract_documents(text,uuid,text,text,integer,integer) TO app_user;
