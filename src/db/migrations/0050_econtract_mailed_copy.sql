-- 완료 메일에 서명본 PDF를 첨부한다(D1~D4). 보낸 사본의 해시를 남겨 "가진 PDF 확인"에서 찾을 수 있게 한다.
ALTER TABLE econtract_deliveries ADD COLUMN attachment text CHECK (attachment IN ('attached','too_large'));
--> statement-breakpoint
ALTER TABLE econtract_deliveries ADD COLUMN copy_hash text CHECK (copy_hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE econtract_deliveries ADD CONSTRAINT econtract_deliveries_attachment
  CHECK ((copy_hash IS NOT NULL) = (attachment IS NOT DISTINCT FROM 'attached') AND (attachment IS NULL OR kind = 'completed'));
--> statement-breakpoint
CREATE INDEX econtract_deliveries_hash ON econtract_deliveries(tenant_id,copy_hash) WHERE copy_hash IS NOT NULL;
--> statement-breakpoint
-- 보내기 직전에 남긴다. 도중에 끊겨도 나간 사본을 알아볼 수 있다. 해시가 없으면 너무 커서 첨부하지 못한 것이다.
CREATE FUNCTION app_econtract_attach_delivery(p_id uuid, p_hash text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.econtract_deliveries d SET copy_hash = p_hash, attachment = CASE WHEN p_hash IS NULL THEN 'too_large' ELSE 'attached' END
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_id AND d.attempted_by IS NOT DISTINCT FROM app_user_id()
      AND (app_user_id() IS NOT NULL OR d.document_id = app_econtract_external())
      AND d.status = 'pending' AND d.kind = 'completed' AND d.attachment IS NULL
      AND app_econtract_completed_role(d.document_id) IS NOT NULL;
  RETURN FOUND;
END $$;
--> statement-breakpoint
DROP FUNCTION app_econtract_mail_targets(uuid);
--> statement-breakpoint
-- 완료된 계약의 직원은 계정을 쓸 수 없어도 알려 준다. 서명할 때 따로 정한 메일이 있을 때만 보내고,
-- 없으면 HR에게 보낼 수 없다고 알린다(D3·D4). 나머지는 0048과 같다.
CREATE FUNCTION app_econtract_mail_targets(p_document uuid)
RETURNS TABLE(revision integer, kind text, party text, email text, company text, sealed jsonb, active boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.revision, CASE WHEN d.status = 'completed' THEN 'completed' ELSE 'turn' END, p.party, u.email, t.name,
    CASE WHEN p.user_id IS NULL THEN v.sealed END, p.user_id IS NULL OR app_econtract_active_user(u.id)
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
DROP FUNCTION app_econtract_verify(text);
--> statement-breakpoint
-- 메일로 보낸 사본도 찾는다. 받은 사람은 HR과 본인에게만 알린다. 나머지는 0047과 같다.
CREATE FUNCTION app_econtract_verify(p_hash text)
RETURNS TABLE(document_id uuid, number text, role text, copied_at text, copied_by text, mailed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT c.document_id, c.number, r.role, to_char(h.at AT TIME ZONE t.timezone,'YYYY-MM-DD HH24:MI:SS'),
    CASE WHEN h.party IS NOT NULL THEN
        CASE WHEN r.role IN ('hr', h.party) THEN CASE h.party WHEN 'company' THEN '회사 서명자' ELSE '계약 상대방' END END
      WHEN r.role = 'hr' OR h.user_id = app_user_id() THEN coalesce(u.email, CASE WHEN h.at IS NOT NULL THEN '계약 상대방(외부인)' END) END,
    h.party IS NOT NULL
  FROM (
    SELECT x.document_id, NULL::uuid AS user_id, NULL::timestamptz AS at, NULL::text AS party FROM public.econtract_documents x
      WHERE x.tenant_id = app_tenant_id() AND x.pdf_hash = p_hash
    UNION ALL
    SELECT y.document_id, y.user_id, y.downloaded_at, NULL FROM public.econtract_downloads y
      WHERE y.tenant_id = app_tenant_id() AND y.copy_hash = p_hash
    UNION ALL
    SELECT z.document_id, NULL, z.attempted_at, z.party FROM public.econtract_deliveries z
      WHERE z.tenant_id = app_tenant_id() AND z.copy_hash = p_hash
  ) h
  JOIN public.econtract_documents c ON c.tenant_id = app_tenant_id() AND c.document_id = h.document_id
  JOIN public.tenants t ON t.id = c.tenant_id
  CROSS JOIN LATERAL (SELECT app_econtract_completed_role(h.document_id) AS role) r
  LEFT JOIN public.users u ON u.tenant_id = c.tenant_id AND u.id = h.user_id
  WHERE r.role IS NOT NULL LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_attach_delivery(uuid,text), app_econtract_mail_targets(uuid), app_econtract_verify(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_attach_delivery(uuid,text), app_econtract_mail_targets(uuid), app_econtract_verify(text) TO app_user;
