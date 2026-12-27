-- 전자계약 일괄 등록과 회사 일괄 서명(X14~X17, B1~B10). 올린 엑셀은 저장하지 않는다.
CREATE TABLE econtract_batches (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  template text NOT NULL CHECK (template ~ '^[a-z-]{1,40}-v[0-9]$'),
  company_signer_id uuid NOT NULL,
  size integer NOT NULL CHECK (size BETWEEN 1 AND 200),
  due_on date NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text,
  UNIQUE (tenant_id,id),
  -- 요청한 사람은 회사 서명자가 될 수 없다(X16).
  CHECK (created_by <> company_signer_id),
  FOREIGN KEY (tenant_id,company_signer_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE INDEX econtract_batches_signer ON econtract_batches(tenant_id,company_signer_id,due_on);
--> statement-breakpoint
CREATE TABLE econtract_batch_deliveries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','mocked','sent','failed')),
  attempted_by uuid NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,batch_id) REFERENCES econtract_batches(tenant_id,id),
  FOREIGN KEY (tenant_id,attempted_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE INDEX econtract_batch_deliveries_batch ON econtract_batch_deliveries(tenant_id,batch_id,attempted_at);
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD COLUMN batch_id uuid;
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_drafts_batch
  FOREIGN KEY (tenant_id,batch_id) REFERENCES econtract_batches(tenant_id,id);
--> statement-breakpoint
-- 한 묶음에 같은 직원은 한 번만 들어간다. 묶음의 계약을 찾는 색인으로도 쓴다.
CREATE UNIQUE INDEX econtract_drafts_batch_employee ON econtract_drafts(tenant_id,batch_id,employee_id) WHERE batch_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER econtract_batch_transaction BEFORE INSERT ON econtract_batches FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
ALTER TABLE econtract_batches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE econtract_batch_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_batches USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
-- 묶음 안에 볼 수 있는 계약이 하나라도 있는 HR만 묶음을 본다.
CREATE POLICY hr_only ON econtract_batches AS RESTRICTIVE USING (EXISTS (
  SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = econtract_batches.tenant_id AND d.batch_id = econtract_batches.id))
  WITH CHECK (app_econtract_actor() AND app_has_role('hr') AND created_by = app_user_id() AND created_at = now());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_batch_deliveries USING (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_batch_deliveries AS RESTRICTIVE USING (EXISTS (
  SELECT 1 FROM econtract_batches b WHERE b.tenant_id = econtract_batch_deliveries.tenant_id AND b.id = batch_id));
--> statement-breakpoint
REVOKE ALL ON econtract_batches, econtract_batch_deliveries FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON econtract_batches TO app_user;
--> statement-breakpoint
GRANT SELECT ON econtract_batch_deliveries TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_batches, econtract_batch_deliveries TO operator_archive_check_owner;
--> statement-breakpoint
-- 계약은 묶음을 만든 트랜잭션에서만 그 묶음에 들어간다. batch_id는 뒤에 바꿀 수 없다(UPDATE 권한 없음).
CREATE FUNCTION guard_econtract_batch_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.econtract_batches b WHERE b.tenant_id = NEW.tenant_id AND b.tenant_id = app_tenant_id()
    AND b.id = NEW.batch_id AND b.created_by = NEW.created_by AND b.company_signer_id = NEW.company_signer_id
    AND b.template = NEW.template AND b.write_transaction_id = txid_current()::text
    -- 커밋 전 검사를 앞당겨 끝낸 뒤에 더 넣는 일도 막는다.
    AND (SELECT count(*) FROM public.econtract_drafts d WHERE d.tenant_id = b.tenant_id AND d.batch_id = b.id) < b.size) THEN
    RAISE EXCEPTION 'Invalid contract batch member';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER econtract_batch_draft_guard BEFORE INSERT ON econtract_drafts
  FOR EACH ROW WHEN (NEW.batch_id IS NOT NULL) EXECUTE FUNCTION guard_econtract_batch_draft();
--> statement-breakpoint
-- 전원이 같은 기한으로 요청된 상태이고 감사가 있어야 커밋된다. 일부만 등록되는 일을 막는다(X14).
CREATE FUNCTION check_econtract_batch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF (SELECT count(*) FROM public.econtract_drafts d WHERE d.tenant_id = NEW.tenant_id AND d.batch_id = NEW.id) <> NEW.size
    OR (SELECT count(*) FROM public.econtract_drafts d
      JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
      WHERE d.tenant_id = NEW.tenant_id AND d.batch_id = NEW.id AND d.status = 'requested' AND d.revision = 1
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
CREATE CONSTRAINT TRIGGER econtract_batch_check AFTER INSERT ON econtract_batches
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_batch();
--> statement-breakpoint
-- 엑셀의 사번으로 찾은 직원. 현재 범위의 재직·휴직자만 나오며 같은 종류의 진행 중인 계약 수도 준다.
CREATE FUNCTION app_econtract_bulk_people(p_emp_nos text[], p_kind text)
RETURNS TABLE(emp_no text, employee_id uuid, user_id uuid, open integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT e.emp_no, e.id, (SELECT u.id FROM public.users u
      WHERE u.tenant_id = e.tenant_id AND u.employee_id = e.id AND app_econtract_active_user(u.id)),
    (SELECT count(*)::integer FROM public.econtract_drafts d
      LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
      WHERE d.tenant_id = e.tenant_id AND d.employee_id = e.id AND regexp_replace(d.template,'-v[0-9]$','') = p_kind
        AND app_econtract_shown_status(d.status, r.due_on) IN ('draft','requested','company_signed'))
  FROM public.employees e
  WHERE e.tenant_id = app_tenant_id() AND cardinality(p_emp_nos) <= 200 AND e.emp_no = ANY(p_emp_nos)
    AND app_econtract_hr(e.id) AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), e.id) s
      WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))
$$;
--> statement-breakpoint
-- HR이 보는 묶음의 계약. 범위 밖 직원은 나오지 않는다. mail은 지금 판의 직원 차례 안내 중 마지막 결과다.
CREATE FUNCTION app_econtract_batch_rows(p_batch uuid)
RETURNS TABLE(id uuid, employee_name text, emp_no text, signer_name text, status text, revision integer, parties_ok boolean, mail text, mail_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.id, e.name, e.emp_no, coalesce(d.company_signer_name, s.name), app_econtract_shown_status(d.status, r.due_on), d.revision,
    app_econtract_signers_ok(d.employee_id,d.employee_user_id,d.company_signer_id), m.status, m.attempted_at
  FROM public.econtract_drafts d
  JOIN public.employees e ON e.tenant_id = d.tenant_id AND e.id = d.employee_id
  LEFT JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
  LEFT JOIN public.users u ON u.tenant_id = d.tenant_id AND u.id = d.company_signer_id
  LEFT JOIN public.employees s ON s.tenant_id = u.tenant_id AND s.id = u.employee_id
  LEFT JOIN LATERAL (SELECT x.status, x.attempted_at FROM public.econtract_deliveries x
    WHERE x.tenant_id = d.tenant_id AND x.document_id = d.id AND x.revision = d.revision AND x.kind = 'turn' AND x.party = 'employee'
    ORDER BY x.attempted_at DESC, x.id LIMIT 1) m ON true
  WHERE d.tenant_id = app_tenant_id() AND d.batch_id = p_batch AND app_econtract_hr(d.employee_id)
  ORDER BY e.emp_no, d.id
$$;
--> statement-breakpoint
-- 회사 서명자가 아직 서명하지 않은 묶음
CREATE FUNCTION app_econtract_batches_waiting()
RETURNS TABLE(id uuid, template text, requested_on text, due_on text, waiting integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT b.id, b.template, to_char(b.created_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(b.due_on,'YYYY-MM-DD'), w.waiting
  FROM public.econtract_batches b
  JOIN public.tenants t ON t.id = b.tenant_id
  CROSS JOIN LATERAL (SELECT count(*)::integer AS waiting FROM public.econtract_drafts d
    WHERE d.tenant_id = b.tenant_id AND d.batch_id = b.id AND d.status = 'requested' AND d.revision = 1) w
  WHERE b.tenant_id = app_tenant_id() AND b.company_signer_id = app_user_id() AND b.due_on >= app_today()
    AND (SELECT app_econtract_actor()) AND w.waiting > 0
  ORDER BY b.created_at, b.id LIMIT 50
$$;
--> statement-breakpoint
-- 회사 서명자가 보는 묶음의 내용. 고쳐서 다시 요청한 계약(2판부터)과 끝난 요청은 빠진다.
CREATE FUNCTION app_econtract_batch_received(p_batch uuid)
RETURNS TABLE(id uuid, size integer, requested_on text, due_on text, status text, signers_ok boolean, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.id, b.size, to_char(b.created_at AT TIME ZONE t.timezone,'YYYY-MM-DD'), to_char(b.due_on,'YYYY-MM-DD'),
    app_econtract_shown_status(d.status, b.due_on),
    d.status <> 'requested' OR app_econtract_signers_ok(d.employee_id,d.employee_user_id,d.company_signer_id), v.sealed
  FROM public.econtract_batches b
  JOIN public.tenants t ON t.id = b.tenant_id
  JOIN public.econtract_drafts d ON d.tenant_id = b.tenant_id AND d.batch_id = b.id
  JOIN public.employees e ON e.tenant_id = d.tenant_id AND e.id = d.employee_id
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  WHERE b.tenant_id = app_tenant_id() AND b.id = p_batch AND b.company_signer_id = app_user_id()
    AND d.company_signer_id = app_user_id() AND d.revision = 1 AND d.status IN ('requested','company_signed','completed')
    AND (SELECT app_econtract_actor())
  ORDER BY e.emp_no, d.id
$$;
--> statement-breakpoint
-- 묶음 안내를 받을 회사 서명자. 아직 서명을 기다리는 계약이 있을 때만 나온다. 이메일은 서버가 보내는 데만 쓴다.
CREATE FUNCTION app_econtract_batch_mail_target(p_batch uuid) RETURNS TABLE(email text, company text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT u.email, t.name FROM public.econtract_batches b
  JOIN public.tenants t ON t.id = b.tenant_id
  JOIN public.users u ON u.tenant_id = b.tenant_id AND u.id = b.company_signer_id
  WHERE b.tenant_id = app_tenant_id() AND b.id = p_batch AND b.due_on >= app_today() AND app_econtract_active_user(u.id)
    AND EXISTS (SELECT 1 FROM public.econtract_drafts d WHERE d.tenant_id = b.tenant_id AND d.batch_id = b.id
      AND d.status = 'requested' AND d.revision = 1 AND app_econtract_hr(d.employee_id))
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_start_batch_delivery(p_id uuid, p_batch uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_econtract_batch_mail_target(p_batch)) THEN RETURN false; END IF;
  INSERT INTO public.econtract_batch_deliveries (id,tenant_id,batch_id,status,attempted_by)
    VALUES (p_id,app_tenant_id(),p_batch,'pending',app_user_id());
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_finish_batch_delivery(p_id uuid, p_status text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.econtract_batch_deliveries d SET status = p_status
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_id AND d.attempted_by = app_user_id() AND d.status = 'pending'
      AND p_status IN ('mocked','sent','failed');
  RETURN FOUND;
END $$;
--> statement-breakpoint
-- 직원 안내를 아직 받지 못한 계약: 보낸 기록이 없거나 마지막 시도가 실패·결과 확인 안 됨이고 1분이 지났다.
-- 회사 서명자는 자기가 서명한 묶음만, HR은 범위 안의 직원만 다룬다.
CREATE FUNCTION app_econtract_batch_mail_due(p_batch uuid, p_skip uuid[], p_limit integer)
RETURNS TABLE(document_id uuid, revision integer, kind text, party text, email text, company text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT w.id, x.revision, x.kind, x.party, x.email, x.company FROM (
    SELECT d.id FROM public.econtract_drafts d
    LEFT JOIN LATERAL (SELECT y.status, y.attempted_at FROM public.econtract_deliveries y
      WHERE y.tenant_id = d.tenant_id AND y.document_id = d.id AND y.revision = d.revision AND y.kind = 'turn' AND y.party = 'employee'
      ORDER BY y.attempted_at DESC, y.id LIMIT 1) m ON true
    WHERE d.tenant_id = app_tenant_id() AND d.batch_id = p_batch AND d.status = 'company_signed' AND d.revision = 1
      AND d.id <> ALL(p_skip) AND (SELECT app_econtract_actor())
      AND (d.company_signer_id = app_user_id() OR app_econtract_hr(d.employee_id))
      AND (m.status IS NULL OR (m.status IN ('failed','pending') AND m.attempted_at < now() - interval '1 minute'))
    ORDER BY d.id
  ) w
  CROSS JOIN LATERAL app_econtract_mail_targets(w.id) x
  WHERE x.party = 'employee' AND x.kind = 'turn' LIMIT least(greatest(p_limit,0),50)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION guard_econtract_batch_draft(), check_econtract_batch(), app_econtract_bulk_people(text[],text), app_econtract_batch_rows(uuid),
  app_econtract_batches_waiting(), app_econtract_batch_received(uuid), app_econtract_batch_mail_target(uuid), app_econtract_start_batch_delivery(uuid,uuid),
  app_econtract_finish_batch_delivery(uuid,text), app_econtract_batch_mail_due(uuid,uuid[],integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_bulk_people(text[],text), app_econtract_batch_rows(uuid),
  app_econtract_batches_waiting(), app_econtract_batch_received(uuid), app_econtract_batch_mail_target(uuid), app_econtract_start_batch_delivery(uuid,uuid),
  app_econtract_finish_batch_delivery(uuid,text), app_econtract_batch_mail_due(uuid,uuid[],integer) TO app_user;
