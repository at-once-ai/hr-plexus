-- 승인된1-7 규정 문서 기반(PRD14.12). 기존 확인용 DB가 아닌 시험/명시적 이관에서만 적용한다.
CREATE TABLE helpdesk_documents (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 revision integer NOT NULL DEFAULT 0 CONSTRAINT helpdesk_documents_revision CHECK (revision >= 0),
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT helpdesk_documents_author FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX helpdesk_documents_tenant_id ON helpdesk_documents(tenant_id,id);
--> statement-breakpoint
CREATE TABLE helpdesk_versions (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 document_id uuid NOT NULL,
 number integer NOT NULL CONSTRAINT helpdesk_versions_number_positive CHECK (number > 0),
 status text NOT NULL DEFAULT 'draft' CONSTRAINT helpdesk_versions_status CHECK (status IN ('draft','published','stopped')),
 effective_from date NOT NULL,
 effective_to date,
 clause_count integer NOT NULL CONSTRAINT helpdesk_versions_clause_count CHECK (clause_count BETWEEN 1 AND 100),
 sealed jsonb NOT NULL,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 published_by uuid,
 published_at timestamptz,
 stopped_by uuid,
 stopped_at timestamptz,
 CONSTRAINT helpdesk_versions_document FOREIGN KEY(tenant_id,document_id) REFERENCES helpdesk_documents(tenant_id,id),
 CONSTRAINT helpdesk_versions_author FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id),
 CONSTRAINT helpdesk_versions_publisher FOREIGN KEY(tenant_id,published_by) REFERENCES users(tenant_id,id),
 CONSTRAINT helpdesk_versions_stopper FOREIGN KEY(tenant_id,stopped_by) REFERENCES users(tenant_id,id),
 CONSTRAINT helpdesk_versions_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
 CONSTRAINT helpdesk_versions_transition_fields CHECK (
  (status='draft' AND published_by IS NULL AND published_at IS NULL AND stopped_by IS NULL AND stopped_at IS NULL)
  OR (status='published' AND published_by IS NOT NULL AND published_at IS NOT NULL AND stopped_by IS NULL AND stopped_at IS NULL)
  OR (status='stopped' AND published_by IS NOT NULL AND published_at IS NOT NULL AND stopped_by IS NOT NULL AND stopped_at IS NOT NULL)
 ),
 CONSTRAINT helpdesk_versions_envelope CHECK (
  jsonb_typeof(sealed)='object' AND sealed ?& ARRAY['keyVersion','nonce','tag','ciphertext']
  AND jsonb_typeof(sealed->'keyVersion')='string' AND sealed->>'keyVersion' ~ '^[A-Za-z0-9_-]{1,40}$'
  AND jsonb_typeof(sealed->'nonce')='string' AND sealed->>'nonce' ~ '^[A-Za-z0-9+/]{16}$'
  AND jsonb_typeof(sealed->'tag')='string' AND sealed->>'tag' ~ '^[A-Za-z0-9+/]{22}==$'
  AND jsonb_typeof(sealed->'ciphertext')='string' AND octet_length(sealed::text) <= 1500000
 )
);
--> statement-breakpoint
CREATE UNIQUE INDEX helpdesk_versions_tenant_id ON helpdesk_versions(tenant_id,id);
--> statement-breakpoint
CREATE UNIQUE INDEX helpdesk_versions_number ON helpdesk_versions(tenant_id,document_id,number);
--> statement-breakpoint
CREATE INDEX helpdesk_versions_visible ON helpdesk_versions(tenant_id,status,effective_from,id);
--> statement-breakpoint
-- 사원 상태는 로그인 자격 확인에만 사용한다. 규정/답변 데이터에 인사정보를 반환하지 않는다.
CREATE FUNCTION app_helpdesk_actor() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog,public,pg_temp AS $$
 SELECT public.app_actor_ok() AND (public.app_is_system() OR
  (public.app_module_subscribed('hr_ops',public.app_today()) AND EXISTS (
   SELECT 1 FROM public.users u WHERE u.id=public.app_user_id() AND u.tenant_id=public.app_tenant_id()
    AND u.disabled_at IS NULL AND NOT u.must_change_password
    AND (u.employee_id IS NULL OR EXISTS (
     SELECT 1 FROM public.app_emp_state(public.app_tenant_id(),public.app_today(),u.employee_id) s
     WHERE s.dimension='status' AND s.text_value IN ('active','leave')
    ))
  )))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_helpdesk_actor() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_helpdesk_actor() TO app_user;
--> statement-breakpoint
ALTER TABLE helpdesk_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_documents USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_documents AS RESTRICTIVE USING((SELECT app_helpdesk_actor())) WITH CHECK((SELECT app_helpdesk_actor()));
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_versions USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_versions AS RESTRICTIVE USING((SELECT app_helpdesk_actor())) WITH CHECK((SELECT app_helpdesk_actor()));
--> statement-breakpoint
CREATE POLICY user_scope ON helpdesk_versions AS RESTRICTIVE FOR SELECT USING(
 app_is_system() OR app_has_role('hr',true)
 OR (status='published' AND effective_from<=app_today() AND (effective_to IS NULL OR effective_to>=app_today()))
);
--> statement-breakpoint
CREATE POLICY user_scope ON helpdesk_documents AS RESTRICTIVE FOR SELECT USING(
 app_is_system() OR app_has_role('hr',true) OR EXISTS(
  SELECT 1 FROM helpdesk_versions v WHERE v.tenant_id=helpdesk_documents.tenant_id AND v.document_id=helpdesk_documents.id
 )
);
--> statement-breakpoint
CREATE POLICY hr_insert ON helpdesk_documents AS RESTRICTIVE FOR INSERT WITH CHECK(
 (app_is_system() OR app_has_role('hr',true)) AND (app_is_system() OR created_by=app_user_id()) AND revision=0
);
--> statement-breakpoint
CREATE POLICY hr_update ON helpdesk_documents AS RESTRICTIVE FOR UPDATE USING(app_is_system() OR app_has_role('hr',true)) WITH CHECK(app_is_system() OR app_has_role('hr',true));
--> statement-breakpoint
CREATE POLICY hr_insert ON helpdesk_versions AS RESTRICTIVE FOR INSERT WITH CHECK(
 (app_is_system() OR app_has_role('hr',true)) AND (app_is_system() OR created_by=app_user_id()) AND status='draft'
);
--> statement-breakpoint
CREATE POLICY hr_update ON helpdesk_versions AS RESTRICTIVE FOR UPDATE USING(app_is_system() OR app_has_role('hr',true)) WITH CHECK(app_is_system() OR app_has_role('hr',true));
--> statement-breakpoint
REVOKE ALL ON helpdesk_documents,helpdesk_versions FROM PUBLIC,app_user;
--> statement-breakpoint
GRANT SELECT,INSERT ON helpdesk_documents,helpdesk_versions TO app_user;
--> statement-breakpoint
-- revision은 버전 보호 트리거만 증가시킨다. 직접 UPDATE는 허용하지 않는다.
--> statement-breakpoint
GRANT UPDATE(status,published_by,published_at,stopped_by,stopped_at,sealed) ON helpdesk_versions TO app_user;
--> statement-breakpoint
CREATE FUNCTION helpdesk_document_revision_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog,public,pg_temp AS $$ BEGIN
 IF NEW.revision <> OLD.revision+1 THEN RAISE EXCEPTION 'Invalid regulation revision' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER helpdesk_document_revision_guard BEFORE UPDATE ON helpdesk_documents FOR EACH ROW EXECUTE FUNCTION helpdesk_document_revision_guard();
--> statement-breakpoint
CREATE FUNCTION helpdesk_version_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('helpdesk.document:'||NEW.tenant_id::text||':'||NEW.document_id::text,0));
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'draft' OR NEW.number<>(SELECT coalesce(max(v.number),0)+1 FROM public.helpdesk_versions v WHERE v.tenant_id=NEW.tenant_id AND v.document_id=NEW.document_id) THEN
   RAISE EXCEPTION 'Invalid regulation draft' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.id
   AND a.actor_user_id=public.app_user_id() AND a.action='helpdesk.regulation.draft'
   AND NOT txid_visible_in_snapshot(a.xmin::text::bigint,txid_current_snapshot())) THEN
   RAISE EXCEPTION 'Regulation draft audit required' USING ERRCODE='23514';
  END IF;
  UPDATE public.helpdesk_documents SET revision=revision+1 WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
  RETURN NEW;
 END IF;
 -- 시스템 키 교체는 암호문 외 모든 메타데이터/공개 상태를 보존한다.
 IF public.app_is_system() THEN
  IF (to_jsonb(NEW)-'sealed') IS DISTINCT FROM (to_jsonb(OLD)-'sealed') THEN
   RAISE EXCEPTION 'Regulation rotation cannot change metadata' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','published_by','published_at','stopped_by','stopped_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','published_by','published_at','stopped_by','stopped_at']) THEN
  RAISE EXCEPTION 'Regulation content is immutable' USING ERRCODE='23514';
 END IF;
 IF OLD.status='draft' AND NEW.status='published' AND NEW.published_by=public.app_user_id() AND NEW.published_at IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM public.helpdesk_versions v WHERE v.tenant_id=NEW.tenant_id AND v.document_id=NEW.document_id
   AND v.id<>NEW.id AND v.status='published' AND (v.effective_to IS NULL OR NEW.effective_from<=v.effective_to)
   AND (NEW.effective_to IS NULL OR v.effective_from<=NEW.effective_to)) THEN
   RAISE EXCEPTION 'Regulation periods overlap' USING ERRCODE='23514';
  END IF;
 ELSIF NOT (OLD.status='published' AND NEW.status='stopped' AND NEW.stopped_by=public.app_user_id()
  AND NEW.stopped_at IS NOT NULL AND NEW.published_by=OLD.published_by AND NEW.published_at=OLD.published_at) THEN
  RAISE EXCEPTION 'Invalid regulation transition' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.id
  AND a.actor_user_id=public.app_user_id()
  AND a.action=CASE WHEN NEW.status='published' THEN 'helpdesk.regulation.publish' ELSE 'helpdesk.regulation.stop' END
  AND NOT txid_visible_in_snapshot(a.xmin::text::bigint,txid_current_snapshot())) THEN
  RAISE EXCEPTION 'Regulation audit required' USING ERRCODE='23514';
 END IF;
 UPDATE public.helpdesk_documents SET revision=revision+1 WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION helpdesk_document_revision_guard(),helpdesk_version_guard() FROM PUBLIC,app_user;
--> statement-breakpoint
CREATE TRIGGER helpdesk_version_guard BEFORE INSERT OR UPDATE ON helpdesk_versions FOR EACH ROW EXECUTE FUNCTION helpdesk_version_guard();
--> statement-breakpoint
-- 운영사 정리 조건은 새 업무 표의 tenant_id 존재만 검사한다. 원문/암호문 접근권한은 주지 않는다.
GRANT SELECT(tenant_id) ON helpdesk_documents,helpdesk_versions TO operator_archive_check_owner;
