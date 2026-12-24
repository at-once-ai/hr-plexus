-- A2a-1: 직원용 규정으로 투영되지 않는 전사HR 전용 연결 전 초안이다.
CREATE FUNCTION app_helpdesk_package_manager() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,public AS $$
 SELECT NOT app_is_system() AND app_helpdesk_actor() AND app_has_role('hr',true)
$$;
--> statement-breakpoint
CREATE TABLE helpdesk_policy_drafts (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 revision integer NOT NULL CHECK(revision > 0 AND revision < 2000000000),
 purpose text NOT NULL CHECK(purpose IN ('adjustment','holdout')),
 stage text NOT NULL DEFAULT 'unlinked' CHECK(stage='unlinked'),
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_bundle_versions (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
 draft_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision > 0 AND revision < 2000000000),
 sealed jsonb NOT NULL CHECK(jsonb_typeof(sealed)='object'
  AND sealed ?& ARRAY['keyVersion','nonce','tag','ciphertext']
  AND (sealed-ARRAY['keyVersion','nonce','tag','ciphertext'])='{}'::jsonb
  AND jsonb_typeof(sealed->'keyVersion')='string'
  AND jsonb_typeof(sealed->'nonce')='string' AND jsonb_typeof(sealed->'tag')='string'
  AND sealed->>'keyVersion' ~ '^[A-Za-z0-9_-]{1,40}$'
  AND sealed->>'nonce' ~ '^[A-Za-z0-9+/]{16}$'
  AND sealed->>'tag' ~ '^[A-Za-z0-9+/]{22}==$'
  AND jsonb_typeof(sealed->'ciphertext')='string' AND octet_length(sealed::text)<=1500000),
 write_transaction_id text,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,draft_id) REFERENCES helpdesk_policy_drafts(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_evaluation_versions (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
 draft_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision > 0 AND revision < 2000000000),
 sealed jsonb NOT NULL CHECK(jsonb_typeof(sealed)='object'
  AND sealed ?& ARRAY['keyVersion','nonce','tag','ciphertext']
  AND (sealed-ARRAY['keyVersion','nonce','tag','ciphertext'])='{}'::jsonb
  AND jsonb_typeof(sealed->'keyVersion')='string'
  AND jsonb_typeof(sealed->'nonce')='string' AND jsonb_typeof(sealed->'tag')='string'
  AND sealed->>'keyVersion' ~ '^[A-Za-z0-9_-]{1,40}$'
  AND sealed->>'nonce' ~ '^[A-Za-z0-9+/]{16}$'
  AND sealed->>'tag' ~ '^[A-Za-z0-9+/]{22}==$'
  AND jsonb_typeof(sealed->'ciphertext')='string' AND octet_length(sealed::text)<=1500000),
 write_transaction_id text,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES helpdesk_policy_bundle_versions(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_draft_requests (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
 actor_id uuid NOT NULL,
 request_id uuid NOT NULL,
 draft_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision > 0 AND revision < 2000000000),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 write_transaction_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES helpdesk_policy_evaluation_versions(tenant_id,draft_id,revision)
);
--> statement-breakpoint
ALTER TABLE helpdesk_policy_drafts ADD CONSTRAINT policy_current_bundle
 FOREIGN KEY(tenant_id,id,revision) REFERENCES helpdesk_policy_bundle_versions(tenant_id,draft_id,revision) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_drafts ADD CONSTRAINT policy_current_evaluation
 FOREIGN KEY(tenant_id,id,revision) REFERENCES helpdesk_policy_evaluation_versions(tenant_id,draft_id,revision) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_drafts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_bundle_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_evaluation_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_draft_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_drafts USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_bundle_versions USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_evaluation_versions USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_draft_requests USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
-- 시스템 문맥은 키도구의 암호문 처리만. 일반 서비스에서 시스템 내용조회는 거부한다.
CREATE POLICY actor_required ON helpdesk_policy_drafts AS RESTRICTIVE USING(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) WITH CHECK(app_helpdesk_package_manager());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_policy_bundle_versions AS RESTRICTIVE USING(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) WITH CHECK(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_policy_evaluation_versions AS RESTRICTIVE USING(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok())) WITH CHECK(app_helpdesk_package_manager() OR (app_is_system() AND app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_policy_draft_requests AS RESTRICTIVE USING(app_helpdesk_package_manager() AND actor_id=app_user_id()) WITH CHECK(app_helpdesk_package_manager() AND actor_id=app_user_id());
--> statement-breakpoint
CREATE POLICY new_draft ON helpdesk_policy_drafts AS RESTRICTIVE FOR INSERT WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id() AND revision=1);
--> statement-breakpoint
CREATE POLICY new_version ON helpdesk_policy_bundle_versions AS RESTRICTIVE FOR INSERT WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
CREATE POLICY new_version ON helpdesk_policy_evaluation_versions AS RESTRICTIVE FOR INSERT WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
REVOKE ALL ON helpdesk_policy_drafts,helpdesk_policy_bundle_versions,helpdesk_policy_evaluation_versions,helpdesk_policy_draft_requests FROM PUBLIC,app_user;
--> statement-breakpoint
GRANT SELECT,INSERT ON helpdesk_policy_drafts,helpdesk_policy_bundle_versions,helpdesk_policy_evaluation_versions,helpdesk_policy_draft_requests TO app_user;
--> statement-breakpoint
GRANT UPDATE(revision) ON helpdesk_policy_drafts TO app_user;
--> statement-breakpoint
GRANT UPDATE(sealed) ON helpdesk_policy_bundle_versions,helpdesk_policy_evaluation_versions TO app_user;
--> statement-breakpoint
CREATE TRIGGER policy_bundle_transaction BEFORE INSERT ON helpdesk_policy_bundle_versions FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_evaluation_transaction BEFORE INSERT ON helpdesk_policy_evaluation_versions FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_request_transaction BEFORE INSERT ON helpdesk_policy_draft_requests FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE FUNCTION guard_policy_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT app_helpdesk_package_manager() THEN RAISE EXCEPTION 'Policy manager required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('helpdesk.policy:'||NEW.tenant_id::text,0));
 IF TG_OP='INSERT' THEN
  IF (SELECT count(*) FROM helpdesk_policy_drafts WHERE tenant_id=NEW.tenant_id)>=50 THEN RAISE EXCEPTION 'Policy capacity exceeded'; END IF;
 ELSIF NEW.revision<>OLD.revision+1 OR (to_jsonb(NEW)-'revision') IS DISTINCT FROM (to_jsonb(OLD)-'revision') THEN
  RAISE EXCEPTION 'Invalid policy revision';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_draft_guard BEFORE INSERT OR UPDATE ON helpdesk_policy_drafts FOR EACH ROW EXECUTE FUNCTION guard_policy_draft();
--> statement-breakpoint
CREATE FUNCTION guard_policy_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NOT app_helpdesk_package_manager() OR NEW.created_by<>app_user_id() OR NOT EXISTS (
   SELECT 1 FROM helpdesk_policy_drafts d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.draft_id AND NEW.revision IN (d.revision,d.revision+1)
  ) THEN RAISE EXCEPTION 'Invalid policy snapshot'; END IF;
 ELSE
  IF NOT app_is_system() OR NOT app_actor_ok() OR
   (to_jsonb(NEW)-'sealed') IS DISTINCT FROM (to_jsonb(OLD)-'sealed') OR NOT EXISTS (
    SELECT 1 FROM audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.draft_id
     AND a.action='helpdesk.package.keys.rotate' AND a.actor_user_id IS NULL
     AND a.detail->>'revision'=NEW.revision::text AND a.write_transaction_id=txid_current()::text
   ) THEN RAISE EXCEPTION 'Policy content is immutable'; END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_bundle_guard BEFORE INSERT OR UPDATE ON helpdesk_policy_bundle_versions FOR EACH ROW EXECUTE FUNCTION guard_policy_version();
--> statement-breakpoint
CREATE TRIGGER policy_evaluation_guard BEFORE INSERT OR UPDATE ON helpdesk_policy_evaluation_versions FOR EACH ROW EXECUTE FUNCTION guard_policy_version();
--> statement-breakpoint
-- 두 분리판/포인터/감사/멱등은 같은 트랜잭션으로만 확정한다.
CREATE FUNCTION check_policy_draft_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE p_id uuid; p_revision integer; p_tenant uuid; p_actor uuid;
BEGIN
 p_tenant:=NEW.tenant_id;
 IF TG_TABLE_NAME='helpdesk_policy_drafts' THEN p_id:=NEW.id; p_actor:=app_user_id();
 ELSIF TG_TABLE_NAME='helpdesk_policy_draft_requests' THEN p_id:=NEW.draft_id; p_actor:=NEW.actor_id;
 ELSE p_id:=NEW.draft_id; p_actor:=NEW.created_by; END IF;
 p_revision:=NEW.revision;
 IF NOT EXISTS(SELECT 1 FROM helpdesk_policy_drafts d WHERE d.tenant_id=p_tenant AND d.id=p_id AND d.revision>=p_revision)
  OR NOT EXISTS(SELECT 1 FROM helpdesk_policy_bundle_versions v WHERE v.tenant_id=p_tenant AND v.draft_id=p_id AND v.revision=p_revision AND v.created_by=p_actor AND v.write_transaction_id=txid_current()::text)
  OR NOT EXISTS(SELECT 1 FROM helpdesk_policy_evaluation_versions v WHERE v.tenant_id=p_tenant AND v.draft_id=p_id AND v.revision=p_revision AND v.created_by=p_actor AND v.write_transaction_id=txid_current()::text)
  OR NOT EXISTS(SELECT 1 FROM helpdesk_policy_draft_requests r WHERE r.tenant_id=p_tenant AND r.draft_id=p_id AND r.revision=p_revision AND r.actor_id=p_actor AND r.write_transaction_id=txid_current()::text)
  OR NOT EXISTS(SELECT 1 FROM audit_logs a WHERE a.tenant_id=p_tenant AND a.target_id=p_id AND a.actor_user_id=p_actor AND a.action='helpdesk.package.snapshot.save' AND a.detail->>'revision'=p_revision::text AND a.write_transaction_id=txid_current()::text)
 THEN RAISE EXCEPTION 'Policy paired snapshots pointer request and audit required'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_draft_write_check AFTER INSERT OR UPDATE ON helpdesk_policy_drafts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_draft_write();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_bundle_write_check AFTER INSERT ON helpdesk_policy_bundle_versions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_draft_write();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_evaluation_write_check AFTER INSERT ON helpdesk_policy_evaluation_versions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_draft_write();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_request_write_check AFTER INSERT ON helpdesk_policy_draft_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_draft_write();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_helpdesk_package_manager(),guard_policy_draft(),guard_policy_version(),check_policy_draft_write() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_helpdesk_package_manager() TO app_user;
--> statement-breakpoint
GRANT SELECT(tenant_id) ON helpdesk_policy_drafts,helpdesk_policy_bundle_versions,helpdesk_policy_evaluation_versions,helpdesk_policy_draft_requests TO operator_archive_check_owner;
