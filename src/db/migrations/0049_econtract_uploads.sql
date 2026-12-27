-- 업무 계약에 올린 PDF의 쪽 그림(X10, P1~P10). 원본은 저장하지 않는다.
-- 그림은 판이 아니라 올린 파일(upload_id)마다 한 번만 둔다. 서명 칸만 고친 새 판은 같은 그림을 가리킨다.
CREATE TABLE econtract_upload_pages (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
  document_id uuid NOT NULL,
  upload_id uuid NOT NULL,
  page integer NOT NULL CHECK (page BETWEEN 1 AND 30),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 6000000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,upload_id,page),
  FOREIGN KEY (tenant_id,document_id) REFERENCES econtract_drafts(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE INDEX econtract_upload_pages_document ON econtract_upload_pages(tenant_id,document_id);
--> statement-breakpoint
ALTER TABLE econtract_upload_pages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_upload_pages USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
-- 한 계약에 올릴 수 있는 파일은 10개까지다. 앞 그림도 이력으로 남아 끝없이 쌓이는 것을 막는다.
CREATE FUNCTION app_econtract_upload_room(p_document uuid, p_upload uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT count(DISTINCT g.upload_id) < 10 FROM public.econtract_upload_pages g
  WHERE g.tenant_id = app_tenant_id() AND g.document_id = p_document AND g.upload_id <> p_upload
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_upload_room(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_upload_room(uuid,uuid) TO app_user;
--> statement-breakpoint
-- 고칠 수 있는 올린 계약에만 그림을 더한다. 더한 그림은 바꾸거나 지울 수 없다.
CREATE POLICY new_page ON econtract_upload_pages AS RESTRICTIVE FOR INSERT WITH CHECK (
  created_by = app_user_id() AND created_at = now() AND EXISTS (SELECT 1 FROM econtract_drafts d
    WHERE d.tenant_id = econtract_upload_pages.tenant_id AND d.id = document_id AND d.template LIKE 'business-upload-%'
      AND app_econtract_editable(d.id)));
--> statement-breakpoint
-- 한 문장으로 여러 파일을 넣어도 걸리도록 넣은 뒤에 센다.
CREATE FUNCTION econtract_upload_limit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT app_econtract_upload_room(NEW.document_id, NEW.upload_id) THEN RAISE EXCEPTION 'econtract upload limit'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER econtract_upload_limit AFTER INSERT ON econtract_upload_pages FOR EACH ROW EXECUTE FUNCTION econtract_upload_limit();
--> statement-breakpoint
-- 읽기는 아래 함수로만 한다.
REVOKE ALL ON econtract_upload_pages FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT INSERT ON econtract_upload_pages TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON econtract_upload_pages TO operator_archive_check_owner;
--> statement-breakpoint
-- 계약을 관리하는 사람이나, 지금 그 계약을 받은 당사자(회사 서명자·인증한 외부인)에게만 한 쪽을 준다.
CREATE FUNCTION app_econtract_page(p_document uuid, p_upload uuid, p_page integer) RETURNS TABLE(sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT g.sealed FROM public.econtract_upload_pages g
  JOIN public.econtract_drafts d ON d.tenant_id = g.tenant_id AND d.id = g.document_id
  WHERE g.tenant_id = app_tenant_id() AND g.document_id = p_document AND g.upload_id = p_upload AND g.page = p_page
    AND (app_econtract_manages(d.area, d.employee_id, d.created_by) OR EXISTS (SELECT 1 FROM app_econtract_received(p_document, 1, 0)))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_page(uuid,uuid,integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_page(uuid,uuid,integer) TO app_user;
--> statement-breakpoint
-- 그림이 든 완료 문서는 지금보다 크다(원본 16MB까지).
ALTER TABLE econtract_documents DROP CONSTRAINT econtract_documents_sealed_check;
--> statement-breakpoint
ALTER TABLE econtract_documents ADD CONSTRAINT econtract_documents_sealed_check
  CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 24000000);
