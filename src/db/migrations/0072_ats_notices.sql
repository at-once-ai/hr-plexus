-- 2-3d-1 지원자 안내 메일과 결과 통보(PRD 5.2 v1.30.122, T1~T3, R11, G8).
-- 회사 공통 글은 ats_notice_templates, 보낸 기록은 ats_notices에 둔다. 보낸 글에는 지원자 이름이 들어가 암호화한 값만 둔다.
CREATE TABLE ats_notice_templates (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('passed', 'rejected', 'delay', 'process')),
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 100 AND subject !~ '[[:cntrl:]]'),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 3000),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- stage_version: 보낼 때의 단계 버전. 결과가 바뀌면 버전도 바뀌어 앞 결과의 통보와 섞이지 않는다.
-- mocked: 시험용으로 처리해 실제로는 나가지 않은 메일.
CREATE TABLE ats_notices (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  application_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('passed', 'rejected', 'delay', 'process')),
  stage_version integer NOT NULL CHECK (stage_version >= 0),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND pg_column_size(sealed) <= 40000),
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'mocked', 'failed')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  tried_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, application_id) REFERENCES ats_applications(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 같은 결과는 한 번만 알린다. 실패하면 같은 기록으로 다시 보낸다.
CREATE UNIQUE INDEX ats_notices_result_once ON ats_notices (tenant_id, application_id, stage_version)
  WHERE kind IN ('passed', 'rejected');
--> statement-breakpoint
-- 지연·전형 안내는 여러 번 보낼 수 있지만 동시에 두 통이 나가지는 않는다.
CREATE UNIQUE INDEX ats_notices_sending_once ON ats_notices (tenant_id, application_id, kind, stage_version)
  WHERE status = 'sending';
--> statement-breakpoint
CREATE INDEX ats_notices_application ON ats_notices (tenant_id, application_id, created_at);
--> statement-breakpoint
CREATE FUNCTION check_ats_notice_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.version <> (CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE OLD.version + 1 END) THEN
    RAISE EXCEPTION '그사이 안내 메일 글이 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_notice_templates_check
  BEFORE INSERT OR UPDATE ON ats_notice_templates
  FOR EACH ROW EXECUTE FUNCTION check_ats_notice_template();
--> statement-breakpoint
CREATE FUNCTION check_ats_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
BEGIN
  -- 단계 이동과 같은 순서로 지원서를 먼저 잠근다. 보내는 사이 결과가 바뀌지 않는다.
  SELECT * INTO a FROM public.ats_applications x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.application_id FOR UPDATE;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR a.id IS NULL OR a.status <> 'received'
    OR public.app_user_id() IS NULL
    OR (a.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '지원자에게 안내할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.tenant_id, NEW.application_id, NEW.kind, NEW.stage_version, NEW.created_by, NEW.created_at)
      IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.application_id, OLD.kind, OLD.stage_version, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION '보낸 기록은 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    -- 결과를 적는 것. 보낸 글과 횟수는 그대로다.
    IF OLD.status = 'sending' AND NEW.status IN ('sent', 'mocked', 'failed')
      AND NEW.attempts = OLD.attempts AND NEW.sealed = OLD.sealed THEN
      NEW.tried_at := OLD.tried_at;
      RETURN NEW;
    END IF;
    -- 다시 보내기. 실패했거나, 서버가 멈춰 10분 넘게 결과를 모르는 것만 된다.
    IF NEW.status <> 'sending' OR NEW.attempts <> OLD.attempts + 1
      OR NOT (OLD.status = 'failed' OR (OLD.status = 'sending' AND OLD.tried_at < now() - interval '10 minutes')) THEN
      RAISE EXCEPTION '다시 보낼 수 없는 안내입니다.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF NEW.status <> 'sending' OR NEW.attempts <> 1 THEN
      RAISE EXCEPTION '안내는 보내는 중 상태로만 만들 수 있습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.created_by := public.app_user_id();
    NEW.created_at := now();
  END IF;
  -- 지금 결과와 다른 통보, 결과가 나온 사람에게 가는 지연·전형 안내를 막는다.
  IF NEW.stage_version <> a.stage_version
    OR (CASE WHEN NEW.kind IN ('passed', 'rejected') THEN a.stage <> NEW.kind
      ELSE a.stage IN ('passed', 'rejected') END) THEN
    RAISE EXCEPTION '그사이 단계가 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  NEW.tried_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_notices_check
  BEFORE INSERT OR UPDATE ON ats_notices
  FOR EACH ROW EXECUTE FUNCTION check_ats_notice();
--> statement-breakpoint
-- 앱에서 알렸거나 보내는 중인 결과는 "안내가 나갔나요?"에 아니라고 답해도 바꿀 수 없다(G8).
CREATE FUNCTION keep_ats_notified_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
BEGIN
  -- 맡지 않은 지원자는 잠그지도 알려 주지도 않는다. 다음에 도는 apply가 권한으로 막는다.
  SELECT * INTO a FROM public.ats_applications x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.application_id
      AND x.tenant_id = public.app_tenant_id() AND x.posting_id = ANY (public.app_ats_review_postings()) FOR UPDATE;
  IF a.stage IN ('passed', 'rejected') AND EXISTS (SELECT 1 FROM public.ats_notices n
    WHERE n.tenant_id = a.tenant_id AND n.application_id = a.id AND n.stage_version = a.stage_version
      AND n.kind = a.stage AND n.status <> 'failed') THEN
    RAISE EXCEPTION '지원자에게 알린 결과는 바꿀 수 없습니다.'
      USING ERRCODE = '23514', CONSTRAINT = 'ats_result_notified';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 이름 순서로 실행되므로 ats_application_events_apply보다 먼저 돈다.
CREATE TRIGGER ats_application_events_a_notified
  BEFORE INSERT ON ats_application_events
  FOR EACH ROW EXECUTE FUNCTION keep_ats_notified_result();
--> statement-breakpoint
-- 모든 지원자의 지금 결과를 알린 공고만 종료한다(R11).
CREATE OR REPLACE FUNCTION check_ats_posting_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.tenant_id = NEW.tenant_id AND a.posting_id = NEW.id AND a.status = 'received'
      AND NOT EXISTS (SELECT 1 FROM public.ats_notices n
        WHERE n.tenant_id = a.tenant_id AND n.application_id = a.id AND n.stage_version = a.stage_version
          AND n.kind = a.stage AND n.status IN ('sent', 'mocked'))) THEN
    RAISE EXCEPTION '결과를 알리지 않은 지원자가 있습니다.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION check_ats_notice_template(), check_ats_notice(), keep_ats_notified_result() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ats_notice_templates, ats_notices FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_notice_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_notices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_notice_templates TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_notice_templates AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor() AND public.app_has_role('hr')))
  WITH CHECK ((SELECT public.app_ats_actor() AND public.app_has_role('hr', true)));
--> statement-breakpoint
CREATE POLICY update_scope ON ats_notice_templates AS RESTRICTIVE FOR UPDATE TO app_user
  USING ((SELECT public.app_has_role('hr', true)));
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_notices TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
-- 면접관도 지원서를 읽을 수 있으므로, 보낸 기록은 맡은 HR인지를 공고로 직접 확인한다.
CREATE POLICY actor_required ON ats_notices AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_actor_ok()) AND EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.id = application_id AND a.posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])))
  WITH CHECK ((SELECT public.app_actor_ok()) AND EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.id = application_id AND a.posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (subject, body, version) ON ats_notice_templates TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (sealed, status, attempts) ON ats_notices TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_notice_templates, ats_notices TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_notice_templates FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_notices FOR SELECT TO operator_archive_check_owner USING (true);
