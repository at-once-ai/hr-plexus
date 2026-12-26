-- 전자계약 완료 PDF, 내려받기 기록, 시험용 메일 기록(S10~S12, U1~U7).
CREATE TABLE econtract_documents (
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL,
  number text NOT NULL CHECK (number ~ '^EC-[0-9]{8}-[A-Z2-9]{8}$'),
  pdf_hash text NOT NULL CHECK (pdf_hash ~ '^[0-9a-f]{64}$'),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 12000000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text,
  PRIMARY KEY (tenant_id,document_id),
  UNIQUE (tenant_id,number),
  FOREIGN KEY (tenant_id,document_id,revision) REFERENCES econtract_requests(tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE econtract_downloads (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  user_id uuid NOT NULL,
  copy_hash text NOT NULL CHECK (copy_hash ~ '^[0-9a-f]{64}$'),
  sealed jsonb CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 10000),
  downloaded_at timestamptz NOT NULL DEFAULT now(),
  write_transaction_id text,
  FOREIGN KEY (tenant_id,document_id) REFERENCES econtract_documents(tenant_id,document_id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE INDEX econtract_downloads_document ON econtract_downloads(tenant_id,document_id,downloaded_at);
--> statement-breakpoint
CREATE INDEX econtract_downloads_hash ON econtract_downloads(tenant_id,copy_hash);
--> statement-breakpoint
CREATE TABLE econtract_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('turn','completed')),
  party text NOT NULL CHECK (party IN ('company','employee')),
  status text NOT NULL CHECK (status IN ('pending','mocked','sent','failed')),
  attempted_by uuid NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,document_id,revision) REFERENCES econtract_requests(tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,attempted_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE INDEX econtract_deliveries_document ON econtract_deliveries(tenant_id,document_id,attempted_at);
--> statement-breakpoint
CREATE TRIGGER econtract_document_transaction BEFORE INSERT ON econtract_documents FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER econtract_download_transaction BEFORE INSERT ON econtract_downloads FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
ALTER TABLE econtract_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE econtract_downloads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE econtract_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_documents USING (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_downloads USING (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_deliveries USING (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_deliveries AS RESTRICTIVE USING (EXISTS (
  SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = econtract_deliveries.tenant_id AND d.id = document_id));
--> statement-breakpoint
-- 완료 PDF와 내려받기 기록은 표로 읽을 수 없고 아래 함수로만 꺼낸다. 메일 기록은 HR이 읽기만 한다.
REVOKE ALL ON econtract_documents, econtract_downloads, econtract_deliveries FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT ON econtract_deliveries TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_documents, econtract_downloads, econtract_deliveries TO operator_archive_check_owner;
--> statement-breakpoint
-- 완료된 계약에서 지금 로그인한 사람의 자격. 당사자가 먼저이고, 아니면 현재 범위의 HR이다.
CREATE FUNCTION app_econtract_completed_role(p_document uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN NOT app_econtract_actor() THEN NULL
    WHEN d.company_signer_id = app_user_id() THEN 'company'
    WHEN d.employee_user_id = app_user_id() THEN 'employee'
    WHEN app_econtract_hr(d.employee_id) THEN 'hr' END
  FROM public.econtract_drafts d WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND d.status = 'completed'
$$;
--> statement-breakpoint
-- 직원이 스스로 문서함을 볼 수 없으면 HR이 사유를 적고 대신 내려받는다(S12). 회사 서명자를 겸한 HR도 같다.
CREATE FUNCTION app_econtract_document_info(p_document uuid) RETURNS TABLE(role text, number text, reason_required boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT r.role, c.number, app_user_id() <> d.employee_user_id AND app_econtract_hr(d.employee_id)
    AND NOT app_econtract_active_user(d.employee_user_id)
  FROM (SELECT app_econtract_completed_role(p_document) AS role) r
  JOIN public.econtract_drafts d ON d.tenant_id = app_tenant_id() AND d.id = p_document
  LEFT JOIN public.econtract_documents c ON c.tenant_id = d.tenant_id AND c.document_id = d.id
  WHERE r.role IS NOT NULL
$$;
--> statement-breakpoint
-- PDF를 만들 재료. 시각은 회사 시간 글자로 준다.
CREATE FUNCTION app_econtract_document_source(p_document uuid)
RETURNS TABLE(revision integer, content jsonb, completed_on text, company_signature jsonb, company_at text, employee_signature jsonb, employee_at text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.revision, v.sealed, to_char(e.signed_at AT TIME ZONE t.timezone,'YYYYMMDD'),
    c.sealed, to_char(c.signed_at AT TIME ZONE t.timezone,'YYYY-MM-DD HH24:MI:SS'),
    e.sealed, to_char(e.signed_at AT TIME ZONE t.timezone,'YYYY-MM-DD HH24:MI:SS')
  FROM public.econtract_drafts d
  JOIN public.tenants t ON t.id = d.tenant_id
  JOIN public.econtract_revisions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.revision = d.revision
  JOIN public.econtract_signatures c ON c.tenant_id = d.tenant_id AND c.document_id = d.id AND c.revision = d.revision AND c.party = 'company'
  JOIN public.econtract_signatures e ON e.tenant_id = d.tenant_id AND e.document_id = d.id AND e.revision = d.revision AND e.party = 'employee'
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_completed_role(d.id) IS NOT NULL
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_store_document(p_document uuid, p_number text, p_hash text, p_sealed jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF app_econtract_completed_role(p_document) IS NULL THEN RETURN false; END IF;
  INSERT INTO public.econtract_documents (tenant_id,document_id,revision,number,pdf_hash,sealed,created_by)
    SELECT d.tenant_id, d.id, d.revision, p_number, p_hash, p_sealed, app_user_id()
    FROM public.econtract_drafts d WHERE d.tenant_id = app_tenant_id() AND d.id = p_document
    ON CONFLICT (tenant_id,document_id) DO NOTHING;
  RETURN FOUND;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_document_file(p_document uuid) RETURNS TABLE(number text, pdf_hash text, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT c.number, c.pdf_hash, c.sealed FROM public.econtract_documents c
  WHERE c.tenant_id = app_tenant_id() AND c.document_id = p_document AND app_econtract_completed_role(p_document) IS NOT NULL
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_log_download(p_id uuid, p_document uuid, p_hash text, p_sealed jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_econtract_document_info(p_document) i
    WHERE i.number IS NOT NULL AND i.reason_required = (p_sealed IS NOT NULL)) THEN RETURN false; END IF;
  INSERT INTO public.econtract_downloads (id,tenant_id,document_id,user_id,copy_hash,sealed)
    VALUES (p_id,app_tenant_id(),p_document,app_user_id(),p_hash,p_sealed);
  RETURN true;
END $$;
--> statement-breakpoint
-- 가진 PDF의 해시가 앱의 원본이나 내려받은 사본과 같은지. 볼 수 있는 계약만 찾는다.
CREATE FUNCTION app_econtract_verify(p_hash text) RETURNS TABLE(document_id uuid, number text, role text, copied_at text, copied_by text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT c.document_id, c.number, r.role, to_char(h.at AT TIME ZONE t.timezone,'YYYY-MM-DD HH24:MI:SS'),
    CASE WHEN r.role = 'hr' OR h.user_id = app_user_id() THEN u.email END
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
-- HR이 보는 내려받기 기록. HR은 계정 표를 읽지 못하므로 받은 사람의 이메일을 여기서 함께 준다.
CREATE FUNCTION app_econtract_download_history(p_document uuid) RETURNS TABLE(id uuid, email text, downloaded_at timestamptz, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT w.id, u.email, w.downloaded_at, w.sealed
  FROM public.econtract_drafts d
  JOIN public.econtract_downloads w ON w.tenant_id = d.tenant_id AND w.document_id = d.id
  JOIN public.users u ON u.tenant_id = w.tenant_id AND u.id = w.user_id
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_hr(d.employee_id)
  ORDER BY w.downloaded_at DESC, w.id LIMIT 50
$$;
--> statement-breakpoint
-- 지금 상태에서 메일을 받을 사람. 이메일은 서버가 보내는 데만 쓰고 화면에 돌려주지 않는다.
CREATE FUNCTION app_econtract_mail_targets(p_document uuid) RETURNS TABLE(revision integer, kind text, party text, email text, company text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT d.revision, CASE WHEN d.status = 'completed' THEN 'completed' ELSE 'turn' END, p.party, u.email, t.name
  FROM public.econtract_drafts d
  JOIN public.tenants t ON t.id = d.tenant_id
  JOIN public.econtract_requests r ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.revision = d.revision
  CROSS JOIN LATERAL (VALUES ('company', d.company_signer_id), ('employee', d.employee_user_id)) p(party, user_id)
  JOIN public.users u ON u.tenant_id = d.tenant_id AND u.id = p.user_id
  WHERE d.tenant_id = app_tenant_id() AND d.id = p_document AND app_econtract_actor()
    AND (app_user_id() IN (d.company_signer_id, d.employee_user_id) OR app_econtract_hr(d.employee_id))
    AND app_econtract_active_user(u.id)
    AND (d.status = 'completed' OR (r.due_on >= app_today()
      AND app_econtract_signers_ok(d.employee_id,d.employee_user_id,d.company_signer_id)
      AND (d.status, p.party) IN (('requested','company'),('company_signed','employee'))))
$$;
--> statement-breakpoint
-- 지금 받을 사람에게 보내는 시도만 먼저 남기고, 보낸 뒤 결과를 채운다.
CREATE FUNCTION app_econtract_start_delivery(p_id uuid, p_document uuid, p_revision integer, p_kind text, p_party text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_econtract_mail_targets(p_document) t
    WHERE t.revision = p_revision AND t.kind = p_kind AND t.party = p_party) THEN RETURN false; END IF;
  INSERT INTO public.econtract_deliveries (id,tenant_id,document_id,revision,kind,party,status,attempted_by)
    VALUES (p_id,app_tenant_id(),p_document,p_revision,p_kind,p_party,'pending',app_user_id());
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_finish_delivery(p_id uuid, p_status text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.econtract_deliveries d SET status = p_status
    WHERE d.tenant_id = app_tenant_id() AND d.id = p_id AND d.attempted_by = app_user_id() AND d.status = 'pending'
      AND p_status IN ('mocked','sent','failed');
  RETURN FOUND;
END $$;
--> statement-breakpoint
-- PDF 생성과 내려받기는 같은 트랜잭션의 감사가 있어야 커밋된다.
CREATE FUNCTION check_econtract_document_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
    AND a.actor_user_id = app_user_id() AND a.action = TG_ARGV[0] AND a.write_transaction_id = NEW.write_transaction_id) THEN
    RAISE EXCEPTION 'Contract document audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_document_check AFTER INSERT ON econtract_documents
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_document_audit('econtract.document.create');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_download_check AFTER INSERT ON econtract_downloads
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_document_audit('econtract.document.download');
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_completed_role(uuid), app_econtract_document_info(uuid), app_econtract_document_source(uuid),
  app_econtract_store_document(uuid,text,text,jsonb), app_econtract_document_file(uuid), app_econtract_log_download(uuid,uuid,text,jsonb),
  app_econtract_verify(text), app_econtract_download_history(uuid), app_econtract_mail_targets(uuid), app_econtract_start_delivery(uuid,uuid,integer,text,text), app_econtract_finish_delivery(uuid,text),
  check_econtract_document_audit() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_document_info(uuid), app_econtract_document_source(uuid),
  app_econtract_store_document(uuid,text,text,jsonb), app_econtract_document_file(uuid), app_econtract_log_download(uuid,uuid,text,jsonb),
  app_econtract_verify(text), app_econtract_download_history(uuid), app_econtract_mail_targets(uuid), app_econtract_start_delivery(uuid,uuid,integer,text,text), app_econtract_finish_delivery(uuid,text) TO app_user;
