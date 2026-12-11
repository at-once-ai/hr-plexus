-- 생성기 결과 중 기존 수동 이관 표/열의 재생성은 제외. 문의 신규 표/제약만 적용한다.
CREATE TABLE helpdesk_inquiries (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 created_by uuid NOT NULL,
 status text NOT NULL DEFAULT 'open' CONSTRAINT helpdesk_inquiries_status CHECK(status IN ('open','resolved','expired')),
 revision integer NOT NULL DEFAULT 1 CONSTRAINT helpdesk_inquiries_revision CHECK(revision>0),
 sealed jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 responded_by uuid,
 responded_at timestamptz,
 CONSTRAINT helpdesk_inquiries_author FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id),
 CONSTRAINT helpdesk_inquiries_responder FOREIGN KEY(tenant_id,responded_by) REFERENCES users(tenant_id,id),
 CONSTRAINT helpdesk_inquiries_expiry CHECK(expires_at=created_at+interval '720 hours'),
 CONSTRAINT helpdesk_inquiries_payload CHECK((status='expired' AND sealed IS NULL) OR (status<>'expired' AND sealed IS NOT NULL)),
 CONSTRAINT helpdesk_inquiries_envelope CHECK(sealed IS NULL OR (
  jsonb_typeof(sealed)='object' AND sealed ?& ARRAY['keyVersion','nonce','tag','ciphertext']
  AND jsonb_typeof(sealed->'keyVersion')='string' AND sealed->>'keyVersion' ~ '^[A-Za-z0-9_-]{1,40}$'
  AND jsonb_typeof(sealed->'nonce')='string' AND sealed->>'nonce' ~ '^[A-Za-z0-9+/]{16}$'
  AND jsonb_typeof(sealed->'tag')='string' AND sealed->>'tag' ~ '^[A-Za-z0-9+/]{22}==$'
  AND jsonb_typeof(sealed->'ciphertext')='string' AND octet_length(sealed::text)<=64000
 )),
 CONSTRAINT helpdesk_inquiries_response CHECK(
  (status='open' AND responded_by IS NULL AND responded_at IS NULL) OR
  (status='resolved' AND responded_by IS NOT NULL AND responded_at IS NOT NULL) OR status='expired'
 )
);
--> statement-breakpoint
CREATE UNIQUE INDEX helpdesk_inquiries_tenant_id ON helpdesk_inquiries(tenant_id,id);
--> statement-breakpoint
CREATE INDEX helpdesk_inquiries_inbox ON helpdesk_inquiries(tenant_id,created_at,id);
--> statement-breakpoint
ALTER TABLE helpdesk_inquiries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_inquiries USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_inquiries AS RESTRICTIVE USING((SELECT app_helpdesk_actor())) WITH CHECK((SELECT app_helpdesk_actor()));
--> statement-breakpoint
CREATE POLICY user_scope ON helpdesk_inquiries AS RESTRICTIVE FOR SELECT USING(
 app_is_system() OR (expires_at>clock_timestamp() AND status<>'expired' AND (created_by=app_user_id() OR app_has_role('hr',true)))
);
--> statement-breakpoint
CREATE POLICY author_insert ON helpdesk_inquiries AS RESTRICTIVE FOR INSERT WITH CHECK(
 (app_is_system() OR created_by=app_user_id()) AND status='open' AND revision=1
);
--> statement-breakpoint
CREATE POLICY hr_update ON helpdesk_inquiries AS RESTRICTIVE FOR UPDATE USING(app_is_system() OR app_has_role('hr',true)) WITH CHECK(app_is_system() OR app_has_role('hr',true));
--> statement-breakpoint
REVOKE ALL ON helpdesk_inquiries FROM PUBLIC,app_user;
--> statement-breakpoint
GRANT SELECT,INSERT ON helpdesk_inquiries TO app_user;
--> statement-breakpoint
GRANT UPDATE(status,revision,sealed,responded_by,responded_at) ON helpdesk_inquiries TO app_user;
--> statement-breakpoint
CREATE FUNCTION helpdesk_inquiry_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE action_name text;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'open' OR NEW.revision<>1 OR NEW.responded_by IS NOT NULL OR NEW.responded_at IS NOT NULL
   OR (NOT public.app_is_system() AND (NEW.created_by<>public.app_user_id() OR abs(extract(epoch FROM clock_timestamp()-NEW.created_at))>60)) THEN
   RAISE EXCEPTION 'Invalid inquiry create' USING ERRCODE='23514';
  END IF;
  action_name:='helpdesk.inquiry.create';
 ELSE
  IF (to_jsonb(NEW)-ARRAY['status','revision','sealed','responded_by','responded_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','revision','sealed','responded_by','responded_at']) THEN
   RAISE EXCEPTION 'Immutable inquiry metadata' USING ERRCODE='23514';
  END IF;
  IF public.app_is_system() THEN
   IF (to_jsonb(NEW)-'sealed') IS NOT DISTINCT FROM (to_jsonb(OLD)-'sealed') AND NEW.sealed IS NOT NULL AND OLD.expires_at>clock_timestamp() THEN RETURN NEW; END IF;
   IF OLD.expires_at>clock_timestamp() OR NEW.status<>'expired' OR NEW.sealed IS NOT NULL OR NEW.revision<>OLD.revision+1
    OR NEW.responded_by IS DISTINCT FROM OLD.responded_by OR NEW.responded_at IS DISTINCT FROM OLD.responded_at THEN
    RAISE EXCEPTION 'Invalid inquiry expiry' USING ERRCODE='23514';
   END IF;
   action_name:='helpdesk.inquiry.expire';
  ELSE
   IF NOT public.app_has_role('hr',true) OR OLD.status<>'open' OR OLD.expires_at<=clock_timestamp()
    OR NEW.status<>'resolved' OR NEW.revision<>OLD.revision+1 OR NEW.responded_by IS DISTINCT FROM public.app_user_id()
    OR NEW.responded_at IS NULL OR abs(extract(epoch FROM clock_timestamp()-NEW.responded_at))>60 THEN
    RAISE EXCEPTION 'Invalid inquiry response' USING ERRCODE='23514';
   END IF;
   action_name:='helpdesk.inquiry.resolve';
  END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.id
  AND a.actor_user_id IS NOT DISTINCT FROM public.app_user_id() AND a.action=action_name
  AND NOT txid_visible_in_snapshot(a.xmin::text::bigint,txid_current_snapshot())) THEN
  RAISE EXCEPTION 'Inquiry audit required' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION helpdesk_inquiry_guard() FROM PUBLIC,app_user;
--> statement-breakpoint
CREATE TRIGGER helpdesk_inquiry_guard BEFORE INSERT OR UPDATE ON helpdesk_inquiries FOR EACH ROW EXECUTE FUNCTION helpdesk_inquiry_guard();
--> statement-breakpoint
GRANT SELECT(tenant_id) ON helpdesk_inquiries TO operator_archive_check_owner;
