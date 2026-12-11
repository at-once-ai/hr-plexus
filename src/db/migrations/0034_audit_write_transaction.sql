-- 과거 행은 NULL 유지. 현재 트랜잭션으로 소급 채우지 않는다.
ALTER TABLE "audit_logs" ADD COLUMN "write_transaction_id" text;--> statement-breakpoint
ALTER TABLE "hr_card_blocks" ADD COLUMN "write_transaction_id" text;--> statement-breakpoint
ALTER TABLE "hr_card_versions" ADD COLUMN "write_transaction_id" text;
--> statement-breakpoint
-- 최상위 트랜잭션 ID라 savepoint에 영향받지 않으며 입력값은 항상 덮어쓴다.
CREATE FUNCTION stamp_write_transaction() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 NEW.write_transaction_id := pg_catalog.txid_current()::text;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION stamp_write_transaction() FROM PUBLIC,app_user;
--> statement-breakpoint
CREATE TRIGGER audit_logs_write_transaction BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER hr_card_blocks_write_transaction BEFORE INSERT OR UPDATE ON hr_card_blocks FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER hr_card_versions_write_transaction BEFORE INSERT OR UPDATE ON hr_card_versions FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_card_request() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF app_is_system() THEN RETURN NEW; END IF;
 IF OLD.status <> 'pending' OR NEW.status NOT IN ('approved','rejected','cancelled') OR NEW.reviewed_by IS DISTINCT FROM app_user_id() OR NEW.reviewed_at IS NULL OR NEW.sealed IS DISTINCT FROM OLD.sealed THEN
  RAISE EXCEPTION 'Invalid record request transition';
 END IF;
 IF NEW.status = 'cancelled' THEN
  IF OLD.created_by IS DISTINCT FROM app_user_id() OR NOT app_record_self(OLD.employee_id) THEN RAISE EXCEPTION 'Invalid record request actor'; END IF;
 ELSE
  IF NOT app_record_hr(OLD.employee_id) OR (NEW.status = 'approved' AND OLD.created_by = app_user_id()) OR (NEW.status = 'rejected' AND NEW.decision IS NULL) THEN RAISE EXCEPTION 'Invalid record request reviewer'; END IF;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id = OLD.tenant_id
  AND a.action = 'record.' || NEW.status AND a.detail->>'requestId' = OLD.id::text
  AND a.write_transaction_id=txid_current()::text) THEN
  RAISE EXCEPTION 'Record request audit required';
 END IF;
 IF NEW.status = 'approved' AND NOT EXISTS (
  SELECT 1 FROM hr_card_blocks b JOIN hr_card_versions v
   ON (v.tenant_id,v.employee_id,v.section,v.version) = (b.tenant_id,b.employee_id,b.section,b.version)
  WHERE b.tenant_id = OLD.tenant_id AND b.employee_id = OLD.employee_id AND b.section = OLD.section
   AND b.version = OLD.base_version + 1 AND v.changed_by = app_user_id()
   AND v.write_transaction_id=txid_current()::text
   AND b.write_transaction_id=txid_current()::text
 ) THEN RAISE EXCEPTION 'Record request version required'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_certificate_update() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF app_is_system() THEN RETURN NEW; END IF;
 IF OLD.status<>'issued' OR NEW.status<>'revoked' OR NEW.sealed IS DISTINCT FROM OLD.sealed OR NEW.revoked_by IS DISTINCT FROM app_user_id()
  OR NOT app_certificate_hr(OLD.employee_id) OR NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id=OLD.tenant_id AND a.action='certificate.revoke' AND a.target_id=OLD.id AND a.write_transaction_id=txid_current()::text) THEN
  RAISE EXCEPTION 'Invalid certificate transition';
 END IF; RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION helpdesk_version_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('helpdesk.document:'||NEW.tenant_id::text||':'||NEW.document_id::text,0));
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'draft' OR NEW.number<>(SELECT coalesce(max(v.number),0)+1 FROM public.helpdesk_versions v WHERE v.tenant_id=NEW.tenant_id AND v.document_id=NEW.document_id) THEN
   RAISE EXCEPTION 'Invalid regulation draft' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.id
   AND a.actor_user_id=public.app_user_id() AND a.action='helpdesk.regulation.draft'
   AND a.write_transaction_id=txid_current()::text) THEN
   RAISE EXCEPTION 'Regulation draft audit required' USING ERRCODE='23514';
  END IF;
  UPDATE public.helpdesk_documents SET revision=revision+1 WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
  RETURN NEW;
 END IF;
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
  AND a.write_transaction_id=txid_current()::text) THEN
  RAISE EXCEPTION 'Regulation audit required' USING ERRCODE='23514';
 END IF;
 UPDATE public.helpdesk_documents SET revision=revision+1 WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION helpdesk_inquiry_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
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
  AND a.write_transaction_id=txid_current()::text) THEN
  RAISE EXCEPTION 'Inquiry audit required' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
