-- 메일이 아닌 방법으로 결과를 알린 기록(PRD 5.2 v1.30.124). direct: HR이 직접 알렸다고 적은 것.
ALTER TABLE ats_notices DROP CONSTRAINT ats_notices_status_check;
--> statement-breakpoint
ALTER TABLE ats_notices ADD CONSTRAINT ats_notices_status_check
  CHECK (status IN ('sending', 'sent', 'mocked', 'failed', 'direct'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_ats_notice() RETURNS trigger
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
    -- 다시 보내기나 직접 알렸음. 실패했거나, 서버가 멈춰 10분 넘게 결과를 모르는 것만 된다.
    IF NEW.status NOT IN ('sending', 'direct') OR NEW.attempts <> OLD.attempts + 1
      OR NOT (OLD.status = 'failed' OR (OLD.status = 'sending' AND OLD.tried_at < now() - interval '10 minutes')) THEN
      RAISE EXCEPTION '다시 보낼 수 없는 안내입니다.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF NEW.status NOT IN ('sending', 'direct') OR NEW.attempts <> 1 THEN
      RAISE EXCEPTION '안내는 보내는 중이나 직접 알렸음으로만 만들 수 있습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.created_by := public.app_user_id();
    NEW.created_at := now();
  END IF;
  IF NEW.status = 'direct' AND NEW.kind NOT IN ('passed', 'rejected') THEN
    RAISE EXCEPTION '직접 알렸음은 결과 통보에만 남깁니다.' USING ERRCODE = '23514';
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
-- 모든 지원자의 지금 결과를 알린 공고만 종료한다(R11).
CREATE OR REPLACE FUNCTION check_ats_posting_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.tenant_id = NEW.tenant_id AND a.posting_id = NEW.id AND a.status = 'received'
      AND NOT EXISTS (SELECT 1 FROM public.ats_notices n
        WHERE n.tenant_id = a.tenant_id AND n.application_id = a.id AND n.stage_version = a.stage_version
          AND n.kind = a.stage AND n.status IN ('sent', 'mocked', 'direct'))) THEN
    RAISE EXCEPTION '결과를 알리지 않은 지원자가 있습니다.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
