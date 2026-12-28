-- 전자계약 만료·갱신 알림과 처리 이력(E1~E8).
ALTER TABLE econtract_revisions ADD COLUMN expires_on date;
--> statement-breakpoint
CREATE INDEX econtract_revisions_expires ON econtract_revisions(tenant_id, expires_on) WHERE expires_on IS NOT NULL;
--> statement-breakpoint
-- 만료 처리 기록(갱신·종료·나중에). 추가만 허용하고 고치거나 지울 수 없다.
CREATE TABLE econtract_expiry_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
  document_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('renewed','ended','snoozed')),
  remind_on date,
  renewed_document_id uuid,
  note text CHECK (note IS NULL OR length(note) <= 500),
  acted_by uuid NOT NULL DEFAULT app_user_id(),
  acted_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text NOT NULL DEFAULT txid_current()::text,
  CHECK ((action = 'snoozed') = (remind_on IS NOT NULL)),
  CHECK ((action = 'renewed') = (renewed_document_id IS NOT NULL)),
  CHECK (renewed_document_id IS DISTINCT FROM document_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES econtract_drafts(tenant_id, id),
  FOREIGN KEY (tenant_id, renewed_document_id) REFERENCES econtract_drafts(tenant_id, id),
  FOREIGN KEY (tenant_id, acted_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX econtract_expiry_actions_doc ON econtract_expiry_actions(tenant_id, document_id, seq DESC);
--> statement-breakpoint
-- 한 계약의 최종 처리(갱신·종료)와 갱신 초안 연결은 각각 한 번만 허용한다.
CREATE UNIQUE INDEX econtract_expiry_actions_final ON econtract_expiry_actions(tenant_id, document_id)
  WHERE action IN ('renewed','ended');
--> statement-breakpoint
CREATE UNIQUE INDEX econtract_expiry_actions_renewed ON econtract_expiry_actions(tenant_id, renewed_document_id)
  WHERE renewed_document_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE econtract_expiry_actions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_expiry_actions USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY area_only ON econtract_expiry_actions AS RESTRICTIVE
  USING (EXISTS (SELECT 1 FROM public.econtract_drafts d WHERE d.tenant_id = econtract_expiry_actions.tenant_id
    AND d.id = econtract_expiry_actions.document_id AND app_econtract_manages(d.area, d.employee_id, d.created_by)));
--> statement-breakpoint
REVOKE ALL ON econtract_expiry_actions FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT ON econtract_expiry_actions TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_expiry_actions TO operator_archive_check_owner;
--> statement-breakpoint
CREATE FUNCTION check_econtract_expiry_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE wanted text;
BEGIN
  wanted := CASE NEW.action
    WHEN 'renewed' THEN 'econtract.expiry.renew'
    WHEN 'ended' THEN 'econtract.expiry.end'
    ELSE 'econtract.expiry.snooze' END;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
    AND a.actor_user_id = app_user_id() AND a.action = wanted AND a.write_transaction_id = NEW.write_transaction_id
    AND a.detail->>'actionId' = NEW.id::text
    AND (NEW.action <> 'renewed' OR a.detail->>'renewedDocumentId' = NEW.renewed_document_id::text)
    AND (NEW.action <> 'snoozed' OR a.detail->>'remindOn' = to_char(NEW.remind_on, 'YYYY-MM-DD'))) THEN
    RAISE EXCEPTION 'Contract expiry audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_expiry_action_check AFTER INSERT ON econtract_expiry_actions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_expiry_audit();
--> statement-breakpoint
-- 완료되고 끝나는 날이 있는 계약만 처리한다. 이미 갱신·종료 처리된 계약은 다시 처리할 수 없다.
CREATE FUNCTION app_econtract_record_expiry(
  p_id uuid, p_document uuid, p_action text, p_remind_on date, p_renewed uuid, p_note text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d public.econtract_drafts; v_expires date;
BEGIN
  IF p_action NOT IN ('renewed','ended','snoozed') THEN RETURN false; END IF;
  SELECT * INTO d FROM public.econtract_drafts x WHERE x.tenant_id = app_tenant_id() AND x.id = p_document FOR UPDATE;
  IF NOT FOUND OR d.status <> 'completed' OR NOT app_econtract_manages(d.area, d.employee_id, d.created_by) THEN
    RETURN false;
  END IF;
  SELECT v.expires_on INTO v_expires FROM public.econtract_revisions v
    WHERE v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision;
  IF v_expires IS NULL THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.econtract_expiry_actions a
    WHERE a.tenant_id = d.tenant_id AND a.document_id = d.id AND a.action IN ('renewed','ended')) THEN
    RETURN false;
  END IF;
  IF p_action = 'snoozed' AND (p_remind_on IS NULL OR p_remind_on <= app_today() OR p_remind_on > app_today() + 365) THEN
    RETURN false;
  END IF;
  IF p_action = 'renewed' AND NOT EXISTS (SELECT 1 FROM public.econtract_drafts n
    WHERE n.tenant_id = d.tenant_id AND n.id = p_renewed AND n.id <> d.id AND n.area = d.area
      AND n.status = 'draft' AND app_econtract_manages(n.area, n.employee_id, n.created_by)) THEN
    RETURN false;
  END IF;
  INSERT INTO public.econtract_expiry_actions (id, tenant_id, document_id, action, remind_on, renewed_document_id, note, acted_by)
    VALUES (p_id, d.tenant_id, d.id, p_action, p_remind_on, p_renewed, p_note, app_user_id());
  RETURN true;
END $$;
--> statement-breakpoint
-- 곧 끝나는 계약 목록(E1~E5). 끝나기 60일 전부터와 지난 계약을 보여 주며, 나중에(snoozed)는 지정한 날부터 다시 보인다.
CREATE FUNCTION app_econtract_expiring(p_area text, p_limit integer, p_offset integer)
RETURNS TABLE(
  id uuid, area text, employee_name text, emp_no text, template text,
  expires_on text, days_left integer, snoozed_count integer, last_remind_on text, parties_ok boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.id, d.area, coalesce(x.name, v.external_name), x.emp_no, d.template,
    to_char(v.expires_on, 'YYYY-MM-DD'), (v.expires_on - app_today())::integer,
    coalesce(sc.cnt, 0)::integer, to_char(a.remind_on, 'YYYY-MM-DD'),
    app_econtract_parties(d.employee_id, d.employee_user_id, d.company_signer_id)
  FROM public.econtract_drafts d
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  LEFT JOIN public.employees x ON x.tenant_id = d.tenant_id AND x.id = d.employee_id
  LEFT JOIN LATERAL (
    SELECT y.action, y.remind_on FROM public.econtract_expiry_actions y
    WHERE y.tenant_id = d.tenant_id AND y.document_id = d.id ORDER BY y.seq DESC LIMIT 1
  ) a ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS cnt FROM public.econtract_expiry_actions y
    WHERE y.tenant_id = d.tenant_id AND y.document_id = d.id AND y.action = 'snoozed'
  ) sc ON true
  WHERE d.tenant_id = app_tenant_id() AND d.status = 'completed' AND v.expires_on IS NOT NULL
    AND (p_area = '' OR d.area = p_area)
    AND app_econtract_manages(d.area, d.employee_id, d.created_by)
    AND NOT EXISTS (SELECT 1 FROM public.econtract_expiry_actions f
      WHERE f.tenant_id = d.tenant_id AND f.document_id = d.id AND f.action IN ('renewed','ended'))
    AND ((a.action IS NULL AND v.expires_on <= app_today() + 60) OR (a.action = 'snoozed' AND a.remind_on <= app_today()))
  ORDER BY v.expires_on ASC, d.id ASC
  LIMIT least(greatest(p_limit, 0), 51) OFFSET greatest(p_offset, 0)
$$;
--> statement-breakpoint
-- 홈 화면과 구역별 곧 끝나는 계약 건수(E4·E5). 권한이 없으면 0이다.
CREATE FUNCTION app_econtract_expiring_counts()
RETURNS TABLE(hr_count integer, business_count integer, hr_urgent integer, business_urgent integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT
    count(*) FILTER (WHERE d.area = 'hr')::integer,
    count(*) FILTER (WHERE d.area = 'business')::integer,
    count(*) FILTER (WHERE d.area = 'hr' AND v.expires_on <= app_today() + 7)::integer,
    count(*) FILTER (WHERE d.area = 'business' AND v.expires_on <= app_today() + 7)::integer
  FROM public.econtract_drafts d
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  LEFT JOIN LATERAL (
    SELECT y.action, y.remind_on FROM public.econtract_expiry_actions y
    WHERE y.tenant_id = d.tenant_id AND y.document_id = d.id ORDER BY y.seq DESC LIMIT 1
  ) a ON true
  WHERE d.tenant_id = app_tenant_id() AND d.status = 'completed' AND v.expires_on IS NOT NULL
    AND app_econtract_manages(d.area, d.employee_id, d.created_by)
    AND NOT EXISTS (SELECT 1 FROM public.econtract_expiry_actions f
      WHERE f.tenant_id = d.tenant_id AND f.document_id = d.id AND f.action IN ('renewed','ended'))
    AND ((a.action IS NULL AND v.expires_on <= app_today() + 60) OR (a.action = 'snoozed' AND a.remind_on <= app_today()))
$$;
--> statement-breakpoint
-- 계약 한 건의 만료 처리 기록(E6). 관리 권한이 있는 사람만 본다.
CREATE FUNCTION app_econtract_expiry_history(p_document uuid)
RETURNS TABLE(id uuid, action text, remind_on text, renewed_document_id uuid, note text, actor_email text, acted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT a.id, a.action, to_char(a.remind_on, 'YYYY-MM-DD'), a.renewed_document_id, a.note, u.email, a.acted_at
  FROM public.econtract_drafts d
  JOIN public.econtract_expiry_actions a ON a.tenant_id = d.tenant_id AND a.document_id = d.id
  LEFT JOIN public.users u ON u.tenant_id = a.tenant_id AND u.id = a.acted_by
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document
    AND app_econtract_manages(d.area, d.employee_id, d.created_by)
  ORDER BY a.seq DESC LIMIT 50
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION check_econtract_expiry_audit(), app_econtract_record_expiry(uuid,uuid,text,date,uuid,text),
  app_econtract_expiring(text,integer,integer), app_econtract_expiring_counts(), app_econtract_expiry_history(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_record_expiry(uuid,uuid,text,date,uuid,text),
  app_econtract_expiring(text,integer,integer), app_econtract_expiring_counts(), app_econtract_expiry_history(uuid) TO app_user;
