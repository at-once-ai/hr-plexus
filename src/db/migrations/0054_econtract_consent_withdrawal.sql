-- 동의서 현황표(C7), 동의 철회 요청(C8), HR 철회 처리와 타 모듈 이벤트 연동(C9).
ALTER TYPE "public"."event_kind" ADD VALUE 'consent_withdrawn';
--> statement-breakpoint
-- 동의 철회 요청·처리 기록(C8·C9). 완료된 동의서('동의함')당 최대 1건이며, 요청 후 HR이 처리하면 불변이다.
CREATE TABLE econtract_consent_withdrawals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
  document_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('requested','stopped_deleted','retained_legal')),
  -- 직원이 요청 시 남긴 선택 메모(암호화 envelope)
  request_sealed jsonb CHECK (request_sealed IS NULL OR (jsonb_typeof(request_sealed) = 'object' AND octet_length(request_sealed::text) <= 10000)),
  requested_by uuid NOT NULL DEFAULT app_user_id(),
  requested_at timestamptz NOT NULL DEFAULT now(),
  request_tx_id text NOT NULL DEFAULT txid_current()::text,
  -- HR 처리 내용(법령 보관 사유·HR 내부 메모, 암호화 envelope)
  resolution_sealed jsonb CHECK (resolution_sealed IS NULL OR (jsonb_typeof(resolution_sealed) = 'object' AND octet_length(resolution_sealed::text) <= 10000)),
  resolved_by uuid,
  resolved_at timestamptz,
  resolve_tx_id text,
  UNIQUE (tenant_id, document_id),
  CHECK ((status = 'requested') = (resolved_by IS NULL AND resolved_at IS NULL AND resolve_tx_id IS NULL AND resolution_sealed IS NULL)),
  CHECK ((status <> 'requested') = (resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolve_tx_id IS NOT NULL AND resolution_sealed IS NOT NULL)),
  FOREIGN KEY (tenant_id, document_id) REFERENCES econtract_drafts(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, resolved_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX econtract_consent_withdrawals_status
  ON econtract_consent_withdrawals(tenant_id, status, requested_at DESC);
--> statement-breakpoint
ALTER TABLE econtract_consent_withdrawals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_consent_withdrawals
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY area_only ON econtract_consent_withdrawals AS RESTRICTIVE
  USING (EXISTS (
    SELECT 1 FROM public.econtract_drafts d
    WHERE d.tenant_id = econtract_consent_withdrawals.tenant_id
      AND d.id = econtract_consent_withdrawals.document_id
      AND app_econtract_hr(d.employee_id)
  ));
--> statement-breakpoint
REVOKE ALL ON econtract_consent_withdrawals FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT ON econtract_consent_withdrawals TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_consent_withdrawals TO operator_archive_check_owner;
--> statement-breakpoint
-- 철회 요청은 삭제할 수 없으며, requested -> (stopped_deleted | retained_legal) 1회 전이만 허용한다.
CREATE FUNCTION guard_econtract_consent_withdrawal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Consent withdrawal records are immutable';
  END IF;
  IF OLD.status <> 'requested'
    OR NEW.status NOT IN ('stopped_deleted','retained_legal')
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.document_id IS DISTINCT FROM OLD.document_id
    OR NEW.request_sealed IS DISTINCT FROM OLD.request_sealed
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.request_tx_id IS DISTINCT FROM OLD.request_tx_id THEN
    RAISE EXCEPTION 'Invalid consent withdrawal transition';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER econtract_consent_withdrawal_guard
  BEFORE UPDATE OR DELETE ON econtract_consent_withdrawals
  FOR EACH ROW EXECUTE FUNCTION guard_econtract_consent_withdrawal();
--> statement-breakpoint
-- 철회 요청·처리는 대상 문서 상태, 감사 로그, 타 모듈 이벤트(C9)와 같은 트랜잭션에서만 커밋된다.
CREATE FUNCTION check_econtract_consent_withdrawal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts;
BEGIN
  SELECT * INTO d FROM public.econtract_drafts x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.document_id;
  IF NOT FOUND OR d.status <> 'completed'
    OR NOT public.app_econtract_is_consent(d.template)
    OR d.consent_choice <> 'agreed'
    OR d.employee_id IS NULL THEN
    RAISE EXCEPTION 'Consent withdrawal target invalid';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' OR d.employee_user_id IS DISTINCT FROM NEW.requested_by
      OR NEW.request_tx_id IS DISTINCT FROM txid_current()::text
      OR NOT EXISTS (
        SELECT 1 FROM public.audit_logs a
        WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
          AND a.actor_user_id = NEW.requested_by
          AND a.action = 'econtract.consent.withdrawal_request'
          AND a.detail->>'withdrawalId' = NEW.id::text
          AND a.write_transaction_id = NEW.request_tx_id
      ) THEN
      RAISE EXCEPTION 'Consent withdrawal request audit required';
    END IF;
  ELSE
    IF NEW.status NOT IN ('stopped_deleted','retained_legal')
      OR NEW.resolve_tx_id IS DISTINCT FROM txid_current()::text
      OR NOT EXISTS (
        SELECT 1 FROM public.audit_logs a
        WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
          AND a.actor_user_id = NEW.resolved_by
          AND a.action = 'econtract.consent.withdrawal_resolve'
          AND a.detail->>'withdrawalId' = NEW.id::text
          AND a.detail->>'resolution' = NEW.status
          AND a.write_transaction_id = NEW.resolve_tx_id
      )
      OR NOT EXISTS (
        SELECT 1 FROM public.events e
        WHERE e.tenant_id = NEW.tenant_id AND e.kind = 'consent_withdrawn'
          AND e.phase = 'confirmed' AND e.status = 'emitted' AND e.subject_type = 'employee'
          AND e.subject_id = d.employee_id AND e.change_id = NEW.id
          AND e.payload->>'resolution' = NEW.status
          AND e.payload->>'documentId' = NEW.document_id::text
      ) THEN
      RAISE EXCEPTION 'Consent withdrawal resolution audit and event required';
    END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_consent_withdrawal_check
  AFTER INSERT OR UPDATE ON econtract_consent_withdrawals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_consent_withdrawal();
--> statement-breakpoint
-- 직원의 동의 철회 요청(C8). 완료된 본인 동의서('동의함')에서만 1회 요청할 수 있다.
CREATE FUNCTION app_econtract_request_withdrawal(
  p_id uuid, p_document uuid, p_sealed jsonb
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts;
BEGIN
  IF p_id IS NULL OR p_document IS NULL OR NOT (SELECT app_econtract_actor()) THEN
    RETURN false;
  END IF;
  SELECT * INTO d FROM public.econtract_drafts x
    WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.status <> 'completed'
    OR NOT public.app_econtract_is_consent(d.template)
    OR d.consent_choice <> 'agreed'
    OR d.employee_id IS NULL
    OR d.employee_user_id IS DISTINCT FROM app_user_id() THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.econtract_consent_withdrawals w
    WHERE w.tenant_id = d.tenant_id AND w.document_id = d.id
  ) THEN
    RETURN false;
  END IF;
  INSERT INTO public.econtract_consent_withdrawals
    (id, tenant_id, document_id, status, request_sealed, requested_by)
  VALUES (p_id, d.tenant_id, d.id, 'requested', p_sealed, app_user_id());
  RETURN true;
END $$;
--> statement-breakpoint
-- HR의 동의 철회 처리(C9). 처리가 완료되면 같은 트랜잭션에서 감사 로그와 consent_withdrawn 이벤트를 기록한다.
CREATE FUNCTION app_econtract_resolve_withdrawal(
  p_document uuid, p_resolution text, p_sealed jsonb
) RETURNS TABLE(withdrawal_id uuid, employee_id uuid, template text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts; v_id uuid;
BEGIN
  IF p_document IS NULL OR p_resolution NOT IN ('stopped_deleted','retained_legal')
    OR p_sealed IS NULL OR NOT (SELECT app_econtract_actor()) THEN
    RETURN;
  END IF;
  SELECT * INTO d FROM public.econtract_drafts x
    WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.status <> 'completed'
    OR NOT public.app_econtract_is_consent(d.template)
    OR d.consent_choice <> 'agreed'
    OR d.employee_id IS NULL
    OR NOT app_econtract_hr(d.employee_id) THEN
    RETURN;
  END IF;
  SELECT w.id INTO v_id FROM public.econtract_consent_withdrawals w
    WHERE w.tenant_id = d.tenant_id AND w.document_id = d.id AND w.status = 'requested'
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE public.econtract_consent_withdrawals SET
      status = p_resolution,
      resolution_sealed = p_sealed,
      resolved_by = app_user_id(),
      resolved_at = now(),
      resolve_tx_id = txid_current()::text
    WHERE tenant_id = d.tenant_id AND id = v_id;
  withdrawal_id := v_id;
  employee_id := d.employee_id;
  template := d.template;
  RETURN NEXT;
END $$;
--> statement-breakpoint
-- 동의서 단건의 철회 요청·처리 정보. 본인 직원과 권한 범위 HR만 조회한다.
CREATE FUNCTION app_econtract_consent_withdrawal(p_document uuid)
RETURNS TABLE(
  id uuid, status text, request_sealed jsonb, requested_at timestamptz,
  resolution_sealed jsonb, resolved_at timestamptz, resolver_email text, is_hr boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT w.id, w.status, w.request_sealed, w.requested_at,
    CASE WHEN app_econtract_hr(d.employee_id) OR w.status = 'retained_legal' THEN w.resolution_sealed END,
    w.resolved_at,
    CASE WHEN app_econtract_hr(d.employee_id) THEN u.email END,
    app_econtract_hr(d.employee_id)
  FROM public.econtract_consent_withdrawals w
  JOIN public.econtract_drafts d ON d.tenant_id = w.tenant_id AND d.id = w.document_id
  LEFT JOIN public.users u ON u.tenant_id = w.tenant_id AND u.id = w.resolved_by
  WHERE w.tenant_id = app_tenant_id() AND w.document_id = p_document
    AND (SELECT app_econtract_actor())
    AND (d.employee_user_id = app_user_id() OR app_econtract_hr(d.employee_id))
$$;
--> statement-breakpoint
-- HR 동의 현황표(C7). 처리 필요(철회 요청)를 최상단에 배치하고, 권한 범위 직원만 돌려준다.
CREATE FUNCTION app_econtract_consent_status(
  p_kind text, p_state text, p_query text, p_limit integer, p_offset integer
) RETURNS TABLE(
  id uuid, employee_name text, emp_no text, template text, state text,
  withdrawal_status text, created_on text, due_on text, completed_on text,
  requested_withdrawal_at timestamptz, resolved_withdrawal_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH rows AS (
    SELECT d.id, x.name AS employee_name, x.emp_no, d.template,
      CASE
        WHEN d.status = 'completed' AND d.consent_choice = 'agreed' AND w.status = 'requested' THEN 'withdrawal_requested'
        WHEN d.status = 'completed' AND d.consent_choice = 'agreed' AND w.status IN ('stopped_deleted','retained_legal') THEN 'withdrawn'
        WHEN d.status = 'completed' AND d.consent_choice = 'agreed' THEN 'agreed'
        WHEN d.status = 'completed' AND d.consent_choice = 'declined' THEN 'declined'
        ELSE 'pending'
      END AS state,
      w.status AS withdrawal_status,
      to_char(d.created_at AT TIME ZONE t.timezone, 'YYYY-MM-DD') AS created_on,
      to_char(r.due_on, 'YYYY-MM-DD') AS due_on,
      to_char(s.signed_at AT TIME ZONE t.timezone, 'YYYY-MM-DD') AS completed_on,
      w.requested_at AS requested_withdrawal_at,
      w.resolved_at AS resolved_withdrawal_at,
      d.created_at
    FROM public.econtract_drafts d
    JOIN public.tenants t ON t.id = d.tenant_id
    JOIN public.employees x ON x.tenant_id = d.tenant_id AND x.id = d.employee_id
    LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    LEFT JOIN public.econtract_signatures s ON s.tenant_id = d.tenant_id AND s.document_id = d.id AND s.revision = d.revision AND s.party = 'employee'
    LEFT JOIN public.econtract_consent_withdrawals w ON w.tenant_id = d.tenant_id AND w.document_id = d.id
    WHERE d.tenant_id = app_tenant_id()
      AND public.app_econtract_is_consent(d.template)
      AND d.employee_id IS NOT NULL
      AND app_econtract_hr(d.employee_id)
      AND (SELECT app_econtract_actor())
      AND (d.status = 'completed' OR d.status = 'draft' OR (d.status = 'company_signed' AND r.due_on >= app_today()))
      AND (p_kind = '' OR regexp_replace(d.template, '-v[0-9]$', '') = p_kind)
      AND length(p_query) <= 100
      AND (p_query = '' OR position(p_query in x.name) > 0 OR position(p_query in x.emp_no) > 0)
  )
  SELECT r.id, r.employee_name, r.emp_no, r.template, r.state, r.withdrawal_status,
    r.created_on, r.due_on, r.completed_on, r.requested_withdrawal_at, r.resolved_withdrawal_at
  FROM rows r
  WHERE p_state = '' OR r.state = p_state
  ORDER BY (r.state <> 'withdrawal_requested'), r.requested_withdrawal_at ASC NULLS LAST, r.created_at DESC, r.id
  LIMIT least(greatest(p_limit, 0), 51) OFFSET greatest(p_offset, 0)
$$;
--> statement-breakpoint
-- HR 동의 현황 요약 건수(C7·홈 처리 필요 알림).
CREATE FUNCTION app_econtract_consent_counts()
RETURNS TABLE(
  total integer, withdrawal_requested integer, agreed integer, declined integer, pending integer, withdrawn integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH rows AS (
    SELECT CASE
      WHEN d.status = 'completed' AND d.consent_choice = 'agreed' AND w.status = 'requested' THEN 'withdrawal_requested'
      WHEN d.status = 'completed' AND d.consent_choice = 'agreed' AND w.status IN ('stopped_deleted','retained_legal') THEN 'withdrawn'
      WHEN d.status = 'completed' AND d.consent_choice = 'agreed' THEN 'agreed'
      WHEN d.status = 'completed' AND d.consent_choice = 'declined' THEN 'declined'
      ELSE 'pending'
    END AS state
    FROM public.econtract_drafts d
    LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
    LEFT JOIN public.econtract_consent_withdrawals w ON w.tenant_id = d.tenant_id AND w.document_id = d.id
    WHERE d.tenant_id = app_tenant_id()
      AND public.app_econtract_is_consent(d.template)
      AND d.employee_id IS NOT NULL
      AND app_econtract_hr(d.employee_id)
      AND (SELECT app_econtract_actor())
      AND (d.status = 'completed' OR d.status = 'draft' OR (d.status = 'company_signed' AND r.due_on >= app_today()))
  )
  SELECT count(*)::integer,
    count(*) FILTER (WHERE state = 'withdrawal_requested')::integer,
    count(*) FILTER (WHERE state = 'agreed')::integer,
    count(*) FILTER (WHERE state = 'declined')::integer,
    count(*) FILTER (WHERE state = 'pending')::integer,
    count(*) FILTER (WHERE state = 'withdrawn')::integer
  FROM rows
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  guard_econtract_consent_withdrawal(),
  check_econtract_consent_withdrawal(),
  app_econtract_request_withdrawal(uuid,uuid,jsonb),
  app_econtract_resolve_withdrawal(uuid,text,jsonb),
  app_econtract_consent_withdrawal(uuid),
  app_econtract_consent_status(text,text,text,integer,integer),
  app_econtract_consent_counts()
FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_econtract_request_withdrawal(uuid,uuid,jsonb),
  app_econtract_resolve_withdrawal(uuid,text,jsonb),
  app_econtract_consent_withdrawal(uuid),
  app_econtract_consent_status(text,text,text,integer,integer),
  app_econtract_consent_counts()
TO app_user;
