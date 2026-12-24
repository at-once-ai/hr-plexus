-- A2a-2: 실제 규정 초안과 연결하되 게시/직원공개는 아직 허용하지 않는다.
ALTER TABLE helpdesk_documents ADD COLUMN write_transaction_id text;
--> statement-breakpoint
ALTER TABLE helpdesk_versions ADD COLUMN write_transaction_id text;
--> statement-breakpoint
CREATE TRIGGER helpdesk_document_write_transaction BEFORE INSERT ON helpdesk_documents FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER helpdesk_version_write_transaction BEFORE INSERT ON helpdesk_versions FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE UNIQUE INDEX helpdesk_versions_document_identity ON helpdesk_versions(tenant_id,document_id,id);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_document_owners (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), document_id uuid NOT NULL, draft_id uuid NOT NULL,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 PRIMARY KEY(tenant_id,document_id), UNIQUE(tenant_id,draft_id,document_id),
 FOREIGN KEY(tenant_id,document_id) REFERENCES helpdesk_documents(tenant_id,id),
 FOREIGN KEY(tenant_id,draft_id) REFERENCES helpdesk_policy_drafts(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_link_sets (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), draft_id uuid NOT NULL, revision integer NOT NULL,
 document_count integer NOT NULL CHECK(document_count BETWEEN 0 AND 10),
 clause_count integer NOT NULL CHECK(clause_count BETWEEN 0 AND 1000),
 sealed jsonb NOT NULL CHECK(jsonb_typeof(sealed)='object' AND sealed ?& ARRAY['keyVersion','nonce','tag','ciphertext']
  AND (sealed-ARRAY['keyVersion','nonce','tag','ciphertext'])='{}'::jsonb
  AND jsonb_typeof(sealed->'keyVersion')='string' AND sealed->>'keyVersion' ~ '^[A-Za-z0-9_-]{1,40}$'
  AND jsonb_typeof(sealed->'nonce')='string' AND sealed->>'nonce' ~ '^[A-Za-z0-9+/]{16}$'
  AND jsonb_typeof(sealed->'tag')='string' AND sealed->>'tag' ~ '^[A-Za-z0-9+/]{22}==$'
  AND jsonb_typeof(sealed->'ciphertext')='string' AND octet_length(sealed::text)<=1500000),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 PRIMARY KEY(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES helpdesk_policy_bundle_versions(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_link_documents (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), draft_id uuid NOT NULL, revision integer NOT NULL,
 document_index integer NOT NULL CHECK(document_index BETWEEN 0 AND 9), document_id uuid NOT NULL, version_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('company','law_reference')), clause_count integer NOT NULL CHECK(clause_count BETWEEN 1 AND 100),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 PRIMARY KEY(tenant_id,draft_id,revision,document_index), UNIQUE(tenant_id,version_id),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES helpdesk_policy_link_sets(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,draft_id,document_id) REFERENCES helpdesk_policy_document_owners(tenant_id,draft_id,document_id),
 FOREIGN KEY(tenant_id,document_id,version_id) REFERENCES helpdesk_versions(tenant_id,document_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_clause_registry (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), version_id uuid NOT NULL, clause_id uuid NOT NULL,
 clause_index integer NOT NULL CHECK(clause_index BETWEEN 0 AND 99),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 PRIMARY KEY(tenant_id,version_id,clause_id), UNIQUE(tenant_id,version_id,clause_index), UNIQUE(tenant_id,clause_id),
 FOREIGN KEY(tenant_id,version_id) REFERENCES helpdesk_policy_link_documents(tenant_id,version_id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_link_requests (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), actor_id uuid NOT NULL, request_id uuid NOT NULL,
 draft_id uuid NOT NULL, revision integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES helpdesk_policy_link_sets(tenant_id,draft_id,revision)
);
--> statement-breakpoint
ALTER TABLE helpdesk_policy_document_owners ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_link_sets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_link_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_clause_registry ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_link_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_document_owners USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_link_sets USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_link_documents USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_clause_registry USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_link_requests USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_document_owners AS RESTRICTIVE USING(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_link_sets AS RESTRICTIVE USING(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) WITH CHECK(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok()));
--> statement-breakpoint
CREATE POLICY insert_manager ON helpdesk_policy_link_sets AS RESTRICTIVE FOR INSERT WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_link_documents AS RESTRICTIVE USING(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_clause_registry AS RESTRICTIVE USING(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_link_requests AS RESTRICTIVE USING(app_helpdesk_package_manager() AND actor_id=app_user_id()) WITH CHECK(app_helpdesk_package_manager() AND actor_id=app_user_id());
--> statement-breakpoint
REVOKE ALL ON helpdesk_policy_document_owners,helpdesk_policy_link_sets,helpdesk_policy_link_documents,helpdesk_policy_clause_registry,helpdesk_policy_link_requests FROM PUBLIC,app_user;
--> statement-breakpoint
GRANT SELECT,INSERT ON helpdesk_policy_document_owners,helpdesk_policy_link_sets,helpdesk_policy_link_documents,helpdesk_policy_clause_registry,helpdesk_policy_link_requests TO app_user;
--> statement-breakpoint
GRANT UPDATE(sealed) ON helpdesk_policy_link_sets TO app_user;
--> statement-breakpoint
CREATE TRIGGER policy_owner_transaction BEFORE INSERT ON helpdesk_policy_document_owners FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_link_set_transaction BEFORE INSERT ON helpdesk_policy_link_sets FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_link_document_transaction BEFORE INSERT ON helpdesk_policy_link_documents FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_clause_transaction BEFORE INSERT ON helpdesk_policy_clause_registry FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_link_request_transaction BEFORE INSERT ON helpdesk_policy_link_requests FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE FUNCTION app_policy_document_owned(p_document uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT (app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) AND EXISTS(
  SELECT 1 FROM public.helpdesk_policy_document_owners o WHERE o.tenant_id=app_tenant_id() AND o.document_id=p_document)
$$;
--> statement-breakpoint
CREATE FUNCTION guard_policy_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT app_helpdesk_package_manager() OR NOT EXISTS(SELECT 1 FROM public.helpdesk_documents d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.document_id
  AND d.revision=0 AND d.created_by=app_user_id() AND d.write_transaction_id=txid_current()::text)
 THEN RAISE EXCEPTION 'Only new policy documents may be owned'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_owner_guard BEFORE INSERT ON helpdesk_policy_document_owners FOR EACH ROW EXECUTE FUNCTION guard_policy_owner();
--> statement-breakpoint
CREATE FUNCTION guard_policy_link_set() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NOT app_helpdesk_package_manager() OR NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_drafts d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.draft_id AND d.revision=NEW.revision)
  THEN RAISE EXCEPTION 'Current policy revision required'; END IF;
 ELSE
  IF NOT app_is_system() OR NOT app_actor_ok() OR (to_jsonb(NEW)-'sealed') IS DISTINCT FROM (to_jsonb(OLD)-'sealed') OR NOT EXISTS(
   SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.draft_id AND a.action='helpdesk.package.links.keys.rotate'
    AND a.actor_user_id IS NULL AND a.detail->>'revision'=NEW.revision::text AND a.write_transaction_id=txid_current()::text)
  THEN RAISE EXCEPTION 'Policy link manifest is immutable'; END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_link_set_guard BEFORE INSERT OR UPDATE ON helpdesk_policy_link_sets FOR EACH ROW EXECUTE FUNCTION guard_policy_link_set();
--> statement-breakpoint
CREATE FUNCTION guard_owned_regulation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.helpdesk_policy_document_owners o WHERE o.tenant_id=NEW.tenant_id AND o.document_id=NEW.document_id) THEN
  IF TG_OP='INSERT' THEN
   IF NOT app_helpdesk_package_manager() OR NEW.status<>'draft' OR NEW.created_by<>app_user_id() THEN RAISE EXCEPTION 'Policy draft manager required'; END IF;
  ELSIF NOT (app_is_system() AND app_actor_ok() AND (to_jsonb(NEW)-'sealed') IS NOT DISTINCT FROM (to_jsonb(OLD)-'sealed')) THEN
   RAISE EXCEPTION 'Policy owned regulations require package workflow';
  END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_owned_regulation_guard BEFORE INSERT OR UPDATE ON helpdesk_versions FOR EACH ROW EXECUTE FUNCTION guard_owned_regulation();
--> statement-breakpoint
CREATE FUNCTION check_policy_links() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p_id uuid; p_revision integer; p_tenant uuid; s public.helpdesk_policy_link_sets%ROWTYPE;
BEGIN
 p_tenant:=NEW.tenant_id;
 IF TG_TABLE_NAME='helpdesk_policy_document_owners' THEN
  SELECT l.draft_id,l.revision INTO p_id,p_revision FROM public.helpdesk_policy_link_documents l WHERE l.tenant_id=p_tenant AND l.draft_id=NEW.draft_id AND l.document_id=NEW.document_id AND l.write_transaction_id=txid_current()::text LIMIT 1;
 ELSIF TG_TABLE_NAME='helpdesk_versions' THEN
  IF NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_document_owners o WHERE o.tenant_id=p_tenant AND o.document_id=NEW.document_id) THEN RETURN NULL; END IF;
  SELECT l.draft_id,l.revision INTO p_id,p_revision FROM public.helpdesk_policy_link_documents l WHERE l.tenant_id=p_tenant AND l.document_id=NEW.document_id AND l.version_id=NEW.id AND l.write_transaction_id=txid_current()::text;
 ELSE p_id:=NEW.draft_id; p_revision:=NEW.revision; END IF;
 SELECT * INTO s FROM public.helpdesk_policy_link_sets WHERE tenant_id=p_tenant AND draft_id=p_id AND revision=p_revision;
 IF NOT FOUND OR s.created_by<>app_user_id() OR s.write_transaction_id<>txid_current()::text THEN RAISE EXCEPTION 'Policy link set required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=p_tenant AND a.target_id=p_id AND a.actor_user_id=app_user_id() AND a.action='helpdesk.package.links.create' AND a.detail->>'revision'=p_revision::text AND a.write_transaction_id=txid_current()::text)
  OR NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_link_requests r WHERE r.tenant_id=p_tenant AND r.draft_id=p_id AND r.revision=p_revision AND r.actor_id=app_user_id() AND r.write_transaction_id=txid_current()::text)
  OR (SELECT count(*) FROM public.helpdesk_policy_link_documents l WHERE l.tenant_id=p_tenant AND l.draft_id=p_id AND l.revision=p_revision)<>s.document_count
  OR (SELECT coalesce(sum(l.clause_count),0) FROM public.helpdesk_policy_link_documents l WHERE l.tenant_id=p_tenant AND l.draft_id=p_id AND l.revision=p_revision)<>s.clause_count
 THEN RAISE EXCEPTION 'Policy link audit request and complete document set required'; END IF;
 IF EXISTS(SELECT 1 FROM public.helpdesk_policy_link_documents l JOIN public.helpdesk_versions v ON v.tenant_id=l.tenant_id AND v.id=l.version_id AND v.document_id=l.document_id
  WHERE l.tenant_id=p_tenant AND l.draft_id=p_id AND l.revision=p_revision AND (
   l.created_by<>app_user_id() OR l.write_transaction_id<>txid_current()::text OR v.created_by<>app_user_id() OR v.status<>'draft' OR v.write_transaction_id<>txid_current()::text OR v.clause_count<>l.clause_count
   OR (SELECT count(*) FROM public.helpdesk_policy_clause_registry c WHERE c.tenant_id=p_tenant AND c.version_id=l.version_id AND c.created_by=app_user_id() AND c.write_transaction_id=txid_current()::text)<>l.clause_count
   OR (SELECT min(c.clause_index) FROM public.helpdesk_policy_clause_registry c WHERE c.tenant_id=p_tenant AND c.version_id=l.version_id)<>0
   OR (SELECT max(c.clause_index) FROM public.helpdesk_policy_clause_registry c WHERE c.tenant_id=p_tenant AND c.version_id=l.version_id)<>l.clause_count-1))
 THEN RAISE EXCEPTION 'Policy link version and complete clause registry required'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
-- 조항은 최대1,000행이다. 행마다 묶음전체를 다시 세지 않고 해당 판의 연결/개수/순번만 검사한다.
CREATE FUNCTION check_policy_clause() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE expected integer; n integer; lo integer; hi integer;
BEGIN
 SELECT l.clause_count INTO expected FROM public.helpdesk_policy_link_documents l WHERE l.tenant_id=NEW.tenant_id AND l.version_id=NEW.version_id
  AND l.created_by=app_user_id() AND l.write_transaction_id=txid_current()::text;
 IF NOT FOUND THEN RAISE EXCEPTION 'Policy link set required'; END IF;
 SELECT count(*),min(c.clause_index),max(c.clause_index) INTO n,lo,hi FROM public.helpdesk_policy_clause_registry c WHERE c.tenant_id=NEW.tenant_id AND c.version_id=NEW.version_id;
 IF n<>expected OR lo<>0 OR hi<>expected-1 THEN RAISE EXCEPTION 'Policy link version and complete clause registry required'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
-- 0037 함수도 임시 표가 실제 표를 가리지 못하도록 같은 검색순서를 쓴다.
ALTER FUNCTION app_helpdesk_package_manager() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION guard_policy_draft() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION guard_policy_version() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION check_policy_draft_write() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_owner_complete AFTER INSERT ON helpdesk_policy_document_owners DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_links();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_link_set_complete AFTER INSERT ON helpdesk_policy_link_sets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_links();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_link_document_complete AFTER INSERT ON helpdesk_policy_link_documents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_links();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_clause_complete AFTER INSERT ON helpdesk_policy_clause_registry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_clause();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_link_request_complete AFTER INSERT ON helpdesk_policy_link_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_links();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_owned_regulation_complete AFTER INSERT ON helpdesk_versions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_links();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_policy_document_owned(uuid),guard_policy_owner(),guard_policy_link_set(),guard_owned_regulation(),check_policy_links(),check_policy_clause() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_policy_document_owned(uuid) TO app_user;
--> statement-breakpoint
GRANT SELECT(tenant_id) ON helpdesk_policy_document_owners,helpdesk_policy_link_sets,helpdesk_policy_link_documents,helpdesk_policy_clause_registry,helpdesk_policy_link_requests TO operator_archive_check_owner;
