-- 카카오톡 알림톡(대체 문자 포함) 발송 기록을 저장한다(D5~D8).
ALTER TABLE econtract_deliveries ADD COLUMN channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email','kakao'));
--> statement-breakpoint
ALTER TABLE econtract_deliveries ADD COLUMN fallback_sms boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE econtract_deliveries ADD CONSTRAINT econtract_deliveries_channel
  CHECK ((attachment IS NULL OR channel = 'email') AND (NOT fallback_sms OR (channel = 'kakao' AND status <> 'failed')));
--> statement-breakpoint
-- 첨부 해시는 완료 메일에만 남긴다. 카카오톡에는 PDF를 붙일 수 없다(D5).
CREATE OR REPLACE FUNCTION app_econtract_attach_delivery(p_id uuid, p_hash text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.econtract_deliveries d SET copy_hash = p_hash, attachment = CASE WHEN p_hash IS NULL THEN 'too_large' ELSE 'attached' END
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_id AND d.attempted_by IS NOT DISTINCT FROM app_user_id()
      AND (app_user_id() IS NOT NULL OR d.document_id = app_econtract_external())
      AND d.status = 'pending' AND d.kind = 'completed' AND d.channel = 'email' AND d.attachment IS NULL
      AND app_econtract_completed_role(d.document_id) IS NOT NULL;
  RETURN FOUND;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_mail_targets(uuid);
--> statement-breakpoint
-- 외부인 여부(external)를 따로 돌려주고, 완료된 직원 계약에서도 계약 이름을 읽을 수 있게 sealed를 함께 준다(D7).
CREATE FUNCTION app_econtract_mail_targets(p_document uuid)
RETURNS TABLE(revision integer, kind text, party text, email text, company text, sealed jsonb, active boolean, external boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.revision, CASE WHEN d.status = 'completed' THEN 'completed' ELSE 'turn' END, p.party, u.email, t.name,
    CASE WHEN p.user_id IS NULL OR (d.status = 'completed' AND p.party = 'employee') THEN v.sealed END,
    p.user_id IS NULL OR app_econtract_active_user(u.id),
    p.user_id IS NULL
  FROM public.econtract_drafts d
  JOIN public.tenants t ON t.id = d.tenant_id
  JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  CROSS JOIN LATERAL (VALUES ('company', d.company_signer_id), ('employee', d.employee_user_id)) p(party, user_id)
  LEFT JOIN public.users u ON u.tenant_id = d.tenant_id AND u.id = p.user_id
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document
    AND ((d.employee_id IS NULL AND d.id = app_econtract_external()) OR (app_econtract_actor()
      AND (coalesce(app_user_id() IN (d.company_signer_id, d.employee_user_id), false) OR app_econtract_manages(d.area, d.employee_id, d.created_by))))
    AND CASE WHEN p.user_id IS NULL THEN app_econtract_link_alive(d.id, d.revision) ELSE app_econtract_active_user(u.id) OR (d.status = 'completed' AND p.party = 'employee') END
    AND (d.status = 'completed' OR (r.due_on >= app_today()
      AND app_econtract_signers_ok(d.employee_id,d.employee_user_id,d.company_signer_id)
      AND (d.status, p.party) IN (('requested','company'),('company_signed','employee'))))
$$;
--> statement-breakpoint
-- 외부인 계약에서만 링크를 만든다. sealed가 직원 완료 계약에도 채워지므로 external로 구분한다.
CREATE OR REPLACE FUNCTION app_econtract_issue_link(p_document uuid, p_hash text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_revision integer; own boolean := coalesce(app_econtract_external() = p_document, false);
BEGIN
  SELECT t.revision INTO v_revision FROM app_econtract_mail_targets(p_document) t WHERE t.party = 'employee' AND t.external;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.econtract_links AS l (tenant_id,document_id,revision,token_hash) VALUES (app_tenant_id(),p_document,v_revision,p_hash)
    ON CONFLICT (tenant_id,document_id,revision) DO UPDATE SET token_hash = excluded.token_hash, failures = 0, issued_at = now(),
      session_hash = CASE WHEN own THEN l.session_hash END, session_until = CASE WHEN own THEN l.session_until END;
  RETURN true;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_start_delivery(uuid,uuid,integer,text,text);
--> statement-breakpoint
-- 카카오톡은 외부인(서명 요청·완료)과 완료된 내부 직원에게만 남길 수 있다(D6).
CREATE FUNCTION app_econtract_start_delivery(
  p_id uuid, p_document uuid, p_revision integer, p_kind text, p_party text, p_channel text DEFAULT 'email'
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF p_channel NOT IN ('email','kakao') THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM app_econtract_mail_targets(p_document) t
    WHERE t.revision = p_revision AND t.kind = p_kind AND t.party = p_party
      AND (p_channel = 'email' OR (t.party = 'employee' AND (t.external OR (t.kind = 'completed' AND t.active))))) THEN
    RETURN false;
  END IF;
  INSERT INTO public.econtract_deliveries (id,tenant_id,document_id,revision,kind,party,channel,status,attempted_by)
    VALUES (p_id,app_tenant_id(),p_document,p_revision,p_kind,p_party,p_channel,'pending',app_user_id());
  RETURN true;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_finish_delivery(uuid,text);
--> statement-breakpoint
CREATE FUNCTION app_econtract_finish_delivery(p_id uuid, p_status text, p_fallback_sms boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_sms boolean := coalesce(p_fallback_sms, false);
BEGIN
  UPDATE public.econtract_deliveries d SET status = p_status, fallback_sms = v_sms
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_id AND d.attempted_by IS NOT DISTINCT FROM app_user_id() AND d.status = 'pending'
      AND (app_user_id() IS NOT NULL OR d.document_id = app_econtract_external())
      AND p_status IN ('mocked','sent','failed')
      AND (NOT v_sms OR (d.channel = 'kakao' AND p_status <> 'failed'));
  RETURN FOUND;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_attach_delivery(uuid,text), app_econtract_mail_targets(uuid), app_econtract_issue_link(uuid,text),
  app_econtract_start_delivery(uuid,uuid,integer,text,text,text), app_econtract_finish_delivery(uuid,text,boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_attach_delivery(uuid,text), app_econtract_mail_targets(uuid), app_econtract_issue_link(uuid,text),
  app_econtract_start_delivery(uuid,uuid,integer,text,text,text), app_econtract_finish_delivery(uuid,text,boolean) TO app_user;
