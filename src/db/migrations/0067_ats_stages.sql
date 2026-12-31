-- 2-3h-2 전형 단계 편집과 끌어서 옮기기(PRD 5.2 v1.30.111, N3~N6, S1~S6).
-- 공고마다 접수와 합격 사이의 단계를 순서대로 둔다. 접수(new)·합격(passed)·불합격(rejected)은 고정이라 넣지 않는다.
-- 단계 하나: id(바뀌지 않음), name, kind, round(면접만. 평가표와 배정이 쓰는 번호로 바뀌지 않음), retired(더 쓰지 않지만 이력이 있음).
CREATE TABLE ats_posting_stages (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  stages jsonb NOT NULL CHECK (jsonb_typeof(stages) = 'array' AND jsonb_array_length(stages) BETWEEN 1 AND 60
    AND pg_column_size(stages) <= 20000),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, posting_id),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 지금 있는 공고: 서류와 최종은 그대로 두고, 면접은 정해 둔 면접 이름 수만큼 나눈다.
-- 여러 개로 나눈 공고의 옛 "면접"은 지난 이력을 읽을 수 있게 쓰지 않는 단계로 남긴다.
INSERT INTO ats_posting_stages (tenant_id, posting_id, stages)
SELECT p.tenant_id, p.id,
  jsonb_build_array(jsonb_build_object('id', 'document', 'name', '서류', 'kind', 'document'))
  || CASE WHEN n.rounds IS NULL THEN
      jsonb_build_array(jsonb_build_object('id', 'interview', 'name', '면접', 'kind', 'interview', 'round', 1))
    ELSE (SELECT jsonb_agg(jsonb_build_object(
        'id', CASE WHEN cardinality(n.rounds) = 1 THEN 'interview' ELSE 'interview-' || r.no END,
        'name', r.name, 'kind', 'interview', 'round', r.no) ORDER BY r.no)
      FROM unnest(n.rounds) WITH ORDINALITY AS r(name, no)) END
  || jsonb_build_array(jsonb_build_object('id', 'final', 'name', '최종', 'kind', 'other'))
  || CASE WHEN cardinality(n.rounds) > 1 THEN
      jsonb_build_array(jsonb_build_object('id', 'interview', 'name', '면접', 'kind', 'interview', 'retired', true))
    ELSE '[]'::jsonb END
FROM ats_postings p
LEFT JOIN ats_interview_plans n ON n.tenant_id = p.tenant_id AND n.posting_id = p.id;
--> statement-breakpoint
-- interview_round: 지원자가 지금 있는 면접의 번호. 면접 단계가 아니면 비어 있다.
ALTER TABLE ats_applications
  DROP CONSTRAINT ats_applications_stage_check,
  ADD COLUMN interview_round integer;
--> statement-breakpoint
ALTER TABLE ats_applications DISABLE TRIGGER USER;
--> statement-breakpoint
-- 면접 단계의 지원자는 아직 평가가 끝나지 않은 첫 면접으로, 모두 끝났으면 마지막 면접으로 옮긴다.
UPDATE ats_applications a SET
  interview_round = x.round,
  stage = CASE WHEN x.rounds > 1 THEN 'interview-' || x.round ELSE 'interview' END
FROM (
  SELECT b.tenant_id, b.id, coalesce(cardinality(n.rounds), 1) AS rounds,
    coalesce((SELECT min(r.no) FROM generate_series(1, cardinality(n.rounds)) AS r(no)
      WHERE NOT EXISTS (SELECT 1 FROM ats_interview_assignments m
          JOIN ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
          WHERE m.tenant_id = b.tenant_id AND m.application_id = b.id AND m.round = r.no AND m.ended_at IS NULL)
        OR EXISTS (SELECT 1 FROM ats_interview_assignments m
          LEFT JOIN ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
          WHERE m.tenant_id = b.tenant_id AND m.application_id = b.id AND m.round = r.no AND m.ended_at IS NULL
            AND e.assignment_id IS NULL)),
      cardinality(n.rounds), 1) AS round
  FROM ats_applications b
  LEFT JOIN ats_interview_plans n ON n.tenant_id = b.tenant_id AND n.posting_id = b.posting_id
  WHERE b.stage = 'interview'
) x
WHERE a.tenant_id = x.tenant_id AND a.id = x.id;
--> statement-breakpoint
ALTER TABLE ats_applications ENABLE TRIGGER USER;
--> statement-breakpoint
ALTER TABLE ats_interview_assignments DISABLE TRIGGER USER;
--> statement-breakpoint
-- 살아 있는 배정은 지원자가 지금 있는 면접에만 둔다. 다른 면접의 배정은 끝내고(평가는 남는다) 그 면접으로 옮긴 뒤 다시 배정한다.
UPDATE ats_interview_assignments m SET ended_at = now()
FROM ats_applications a
WHERE a.tenant_id = m.tenant_id AND a.id = m.application_id AND m.ended_at IS NULL
  AND m.round IS DISTINCT FROM a.interview_round;
--> statement-breakpoint
ALTER TABLE ats_interview_assignments ENABLE TRIGGER USER;
--> statement-breakpoint
ALTER TABLE ats_applications ADD CONSTRAINT ats_applications_stage_check CHECK (stage ~ '^[a-z][a-z0-9-]{0,39}$');
--> statement-breakpoint
-- 한 면접의 번호는 다시 쓰지 않으므로 5를 넘을 수 있다.
ALTER TABLE ats_interview_assignments DROP CONSTRAINT ats_interview_assignments_round_check;
--> statement-breakpoint
ALTER TABLE ats_interview_assignments ADD CONSTRAINT ats_interview_assignments_round_check CHECK (round BETWEEN 1 AND 99);
--> statement-breakpoint
-- undo: 마지막 이동을 되돌린 기록. notified: 되돌리거나 결과를 바꿀 때 "안내가 나갔나요?"에 답한 값(S4).
ALTER TABLE ats_application_events
  ADD COLUMN undo boolean NOT NULL DEFAULT false,
  ADD COLUMN notified boolean;
--> statement-breakpoint
CREATE FUNCTION add_ats_posting_stages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.ats_posting_stages (tenant_id, posting_id, stages) VALUES (NEW.tenant_id, NEW.id,
    '[{"id":"document","name":"서류","kind":"document"},{"id":"interview","name":"면접","kind":"interview","round":1},{"id":"final","name":"최종","kind":"other"}]');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_postings_add_stages AFTER INSERT ON ats_postings
  FOR EACH ROW EXECUTE FUNCTION add_ats_posting_stages();
--> statement-breakpoint
-- 단계 고치기(N3, N4, S3, S5). 지원자 이동은 이 줄을 공유 잠금으로 잡으므로, 여기서는 먼저 끝난 이동이 모두 보인다.
CREATE FUNCTION check_ats_posting_stages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  s jsonb;
  o jsonb;
  n jsonb;
  v_used boolean;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id()
    OR (OLD.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '전형 단계를 정할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF NEW.posting_id <> OLD.posting_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.version <> OLD.version + 1
    OR EXISTS (SELECT 1 FROM public.ats_postings p
      WHERE p.tenant_id = OLD.tenant_id AND p.id = OLD.posting_id AND p.status = 'ended') THEN
    RAISE EXCEPTION '전형 단계를 바꿀 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  FOR s IN SELECT value FROM jsonb_array_elements(NEW.stages) LOOP
    IF jsonb_typeof(s) <> 'object' THEN
      RAISE EXCEPTION '전형 단계의 형식이 올바르지 않습니다.' USING ERRCODE = '23514';
    END IF;
    SELECT value INTO o FROM jsonb_array_elements(OLD.stages) WHERE value ->> 'id' = s ->> 'id';
    -- 이미 쓰지 않는 단계는 그대로만 둔다.
    IF FOUND AND o ? 'retired' THEN
      IF s IS DISTINCT FROM o THEN
        RAISE EXCEPTION '쓰지 않는 단계는 고칠 수 없습니다.' USING ERRCODE = '23514';
      END IF;
      CONTINUE;
    END IF;
    IF s - ARRAY['id', 'name', 'kind', 'round', 'retired'] <> '{}'::jsonb
      OR jsonb_typeof(s -> 'id') IS DISTINCT FROM 'string' OR jsonb_typeof(s -> 'name') IS DISTINCT FROM 'string'
      OR (s ->> 'id') !~ '^[a-z][a-z0-9-]{0,39}$' OR s ->> 'id' IN ('new', 'passed', 'rejected')
      OR char_length(btrim(s ->> 'name')) NOT BETWEEN 1 AND 30
      OR coalesce(s ->> 'kind', '') NOT IN ('document', 'interview', 'task', 'other')
      OR (s ->> 'kind' = 'interview') <> (s ? 'round')
      OR (s ? 'round' AND (s ->> 'round') !~ '^[1-9][0-9]?$')
      OR (s ? 'retired' AND (o IS NULL OR s -> 'retired' <> 'true'::jsonb)) THEN
      RAISE EXCEPTION '전형 단계의 형식이 올바르지 않습니다.' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF (SELECT count(*) <> count(DISTINCT value ->> 'id')
        OR count(value -> 'round') <> count(DISTINCT value ->> 'round')
        OR count(*) FILTER (WHERE NOT value ? 'retired') NOT BETWEEN 1 AND 8
        OR count(*) FILTER (WHERE NOT value ? 'retired' AND value ->> 'kind' = 'interview') > 5
        OR count(*) FILTER (WHERE NOT value ? 'retired')
          <> count(DISTINCT btrim(value ->> 'name')) FILTER (WHERE NOT value ? 'retired')
      FROM jsonb_array_elements(NEW.stages)) THEN
    RAISE EXCEPTION '전형 단계의 수나 이름이 올바르지 않습니다.' USING ERRCODE = '23514';
  END IF;
  FOR o IN SELECT value FROM jsonb_array_elements(OLD.stages) LOOP
    n := (SELECT value FROM jsonb_array_elements(NEW.stages) WHERE value ->> 'id' = o ->> 'id');
    v_used := EXISTS (SELECT 1 FROM public.ats_application_events e
        JOIN public.ats_applications a ON a.tenant_id = e.tenant_id AND a.id = e.application_id
        WHERE a.tenant_id = OLD.tenant_id AND a.posting_id = OLD.posting_id
          AND o ->> 'id' IN (e.from_stage, e.to_stage))
      OR EXISTS (SELECT 1 FROM public.ats_applications a
        WHERE a.tenant_id = OLD.tenant_id AND a.posting_id = OLD.posting_id AND a.stage = o ->> 'id')
      OR EXISTS (SELECT 1 FROM public.ats_interview_assignments m
        WHERE m.tenant_id = OLD.tenant_id AND m.posting_id = OLD.posting_id
          AND m.round = (o ->> 'round')::integer);
    IF n IS NULL THEN
      IF v_used OR o ? 'retired' THEN
        RAISE EXCEPTION '이력이 있는 단계는 지울 수 없습니다.'
          USING ERRCODE = '23514', CONSTRAINT = 'ats_stage_used';
      END IF;
      CONTINUE;
    END IF;
    IF v_used AND (n ->> 'kind', n ->> 'round') IS DISTINCT FROM (o ->> 'kind', o ->> 'round') THEN
      RAISE EXCEPTION '이력이 있는 단계의 종류는 바꿀 수 없습니다.'
        USING ERRCODE = '23514', CONSTRAINT = 'ats_stage_kind';
    END IF;
    IF n ? 'retired' AND EXISTS (SELECT 1 FROM public.ats_applications a
        WHERE a.tenant_id = OLD.tenant_id AND a.posting_id = OLD.posting_id AND a.stage = o ->> 'id') THEN
      RAISE EXCEPTION '지원자가 있는 단계는 지울 수 없습니다.'
        USING ERRCODE = '23514', CONSTRAINT = 'ats_stage_occupied';
    END IF;
  END LOOP;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_posting_stages_check BEFORE UPDATE ON ats_posting_stages
  FOR EACH ROW EXECUTE FUNCTION check_ats_posting_stages();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_ats_application() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  p public.ats_postings;
  v_review text[] := ARRAY['stage', 'interview_round', 'stage_version', 'first_viewed_at', 'decided_at'];
  v_mail text[] := ARRAY['link_hash', 'mails', 'expires_at'];
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() THEN
    RAISE EXCEPTION '지원서를 처리할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF public.app_ats_intake() IS NOT TRUE THEN
    IF TG_OP <> 'UPDATE' OR OLD.status <> 'received'
      OR (OLD.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE
      OR to_jsonb(NEW) - v_review IS DISTINCT FROM to_jsonb(OLD) - v_review THEN
      RAISE EXCEPTION '지원서를 처리할 권한이 없습니다.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'received' THEN
    -- 접수한 뒤에는 링크가 유효할 때 이메일을 확인하거나, 확인 전에 메일을 다시 보내는 것만 된다(B4).
    IF OLD.email_confirmed_at IS NOT NULL
      OR NOT (
        (NEW.email_confirmed_at IS NOT NULL AND OLD.link_hash IS NOT NULL AND OLD.expires_at >= clock_timestamp()
          AND to_jsonb(NEW) - 'email_confirmed_at' = to_jsonb(OLD) - 'email_confirmed_at')
        OR (NEW.email_confirmed_at IS NULL AND NEW.link_hash IS NOT NULL AND NEW.mails = OLD.mails + 1
          AND to_jsonb(NEW) - v_mail = to_jsonb(OLD) - v_mail)) THEN
      RAISE EXCEPTION '접수한 지원서는 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.expires_at < clock_timestamp()
      OR (NEW.id, NEW.tenant_id, NEW.posting_id, NEW.ticket_hash, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.posting_id, OLD.ticket_hash, OLD.created_at) THEN
      RAISE EXCEPTION '시간이 지난 지원서는 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status <> 'unconfirmed' THEN
    RAISE EXCEPTION '지원서는 작성 중 상태로만 만들 수 있습니다.' USING ERRCODE = '23514';
  END IF;
  IF NEW.stage <> 'new' OR NEW.interview_round IS NOT NULL OR NEW.stage_version <> 0 OR NEW.first_viewed_at IS NOT NULL
    OR NEW.email_confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION '접수하면서 단계나 이메일 확인을 정할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  -- 공고가 같은 때 마감되거나 종료되지 않게 잡아 둔다.
  SELECT * INTO p FROM public.ats_postings x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.posting_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION '공고가 없습니다.' USING ERRCODE = '23514'; END IF;
  IF NEW.status = 'received' THEN
    -- 마감 직전에 쓰기 시작한 지원서는 첨부를 올리는 사이 마감돼도 낼 수 있다.
    IF p.status NOT IN ('published', 'closed') OR NEW.link_hash IS NULL
      OR (NEW.sealed, NEW.email_key, NEW.phone_key, NEW.posting_version)
        IS DISTINCT FROM (OLD.sealed, OLD.email_key, OLD.phone_key, OLD.posting_version) THEN
      RAISE EXCEPTION '지금은 접수를 마칠 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.received_at := now();
  ELSIF TG_OP = 'INSERT' OR NEW.sealed IS DISTINCT FROM OLD.sealed THEN
    IF p.status <> 'published' OR p.closes_on < public.app_today() OR NEW.posting_version <> p.version THEN
      RAISE EXCEPTION '접수 중인 공고가 아니거나 공고가 바뀌었습니다.' USING ERRCODE = '40001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 단계 이력을 넣으면 지원서의 단계와 면접 번호가 함께 바뀐다.
CREATE OR REPLACE FUNCTION apply_ats_application_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
  e public.ats_application_events;
  v_stages jsonb;
  v_order text[];
  v_decided boolean;
  v_back boolean;
BEGIN
  SELECT * INTO a FROM public.ats_applications x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.application_id FOR UPDATE;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR a.id IS NULL OR a.status <> 'received'
    OR (a.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '지원자의 단계를 바꿀 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF NEW.version IS DISTINCT FROM a.stage_version + 1 THEN
    RAISE EXCEPTION '그사이 단계가 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  -- 옮기는 사이 단계가 바뀌거나 지워지지 않게 잡아 둔다. 지원서 → 단계 순서로만 잠근다.
  SELECT t.stages INTO v_stages FROM public.ats_posting_stages t
    WHERE t.tenant_id = a.tenant_id AND t.posting_id = a.posting_id FOR SHARE;
  v_order := ARRAY(SELECT s.value ->> 'id' FROM jsonb_array_elements(v_stages) WITH ORDINALITY AS s(value, no)
    WHERE NOT s.value ? 'retired' ORDER BY s.no);
  v_decided := a.stage IN ('passed', 'rejected');
  IF NEW.to_stage = a.stage OR NEW.to_stage IS NULL
    OR NOT (NEW.to_stage = ANY (ARRAY['new', 'passed', 'rejected'] || v_order)) THEN
    RAISE EXCEPTION '옮길 수 없는 단계입니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_stage_target';
  END IF;
  -- 이미 알린 결과는 바꿀 수 없다(G8, S4).
  IF v_decided AND NEW.notified IS DISTINCT FROM false THEN
    RAISE EXCEPTION '지원자에게 알린 결과는 바꿀 수 없습니다.'
      USING ERRCODE = '23514', CONSTRAINT = 'ats_result_notified';
  END IF;
  IF NEW.undo THEN
    -- 옮긴 본인이, 그 지원자의 마지막 이동만 되돌린다.
    SELECT * INTO e FROM public.ats_application_events x
      WHERE x.tenant_id = a.tenant_id AND x.application_id = a.id AND x.version = a.stage_version;
    IF e.version IS NULL OR e.undo OR e.created_by IS DISTINCT FROM public.app_user_id()
      OR e.to_stage <> a.stage OR e.from_stage <> NEW.to_stage OR NEW.notified IS NULL THEN
      RAISE EXCEPTION '되돌릴 수 없는 이동입니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_undo_refused';
    END IF;
    -- 내는 중인 평가가 있으면 끝나기를 기다렸다가 본다. 지원서 → 배정 순서로 잠근다.
    PERFORM 1 FROM public.ats_interview_assignments m
      WHERE m.tenant_id = a.tenant_id AND m.application_id = a.id ORDER BY m.id FOR UPDATE;
    IF NEW.reason IS NULL AND (NEW.notified OR EXISTS (SELECT 1 FROM public.ats_evaluations v
        JOIN public.ats_interview_assignments m ON m.tenant_id = v.tenant_id AND m.id = v.assignment_id
        WHERE m.tenant_id = a.tenant_id AND m.application_id = a.id AND v.submitted_at >= e.created_at)) THEN
      RAISE EXCEPTION '되돌리는 이유가 필요합니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_undo_reason';
    END IF;
  ELSE
    IF NOT v_decided THEN NEW.notified := NULL; END IF;
    v_back := v_decided OR coalesce(array_position('new'::text || v_order, NEW.to_stage)
      < array_position('new'::text || v_order, a.stage), false);
    -- 합격은 마지막 단계에서만 정한다(S1).
    IF (NEW.to_stage = 'passed' AND a.stage IS DISTINCT FROM v_order[cardinality(v_order)])
      OR (v_back AND NEW.reason IS NULL) THEN
      RAISE EXCEPTION '옮길 수 없는 단계입니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_stage_target';
    END IF;
  END IF;
  NEW.from_stage := a.stage;
  NEW.created_by := public.app_user_id();
  NEW.created_at := now();
  UPDATE public.ats_applications SET stage = NEW.to_stage, stage_version = NEW.version,
    interview_round = (SELECT (s.value ->> 'round')::integer FROM jsonb_array_elements(v_stages) s
      WHERE s.value ->> 'id' = NEW.to_stage),
    decided_at = CASE WHEN NEW.to_stage IN ('passed', 'rejected') THEN now() END
    WHERE tenant_id = NEW.tenant_id AND id = NEW.application_id;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DROP TRIGGER ats_application_events_end_interviews ON ats_application_events;
--> statement-breakpoint
-- 단계를 옮기면 살아 있는 배정이 모두 끝난다(V5). 배정은 지금 있는 면접에만 할 수 있다.
-- 되돌리면 그 이동으로 끝난 배정을 되살린다. 끝난 때가 이동한 때와 같은 배정이 그것이다.
CREATE OR REPLACE FUNCTION end_ats_interviews() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.ats_interview_assignments m SET ended_at = now()
    WHERE m.tenant_id = NEW.tenant_id AND m.application_id = NEW.application_id AND m.ended_at IS NULL;
  IF NEW.undo THEN
    UPDATE public.ats_interview_assignments m SET ended_at = NULL
      FROM public.ats_application_events e, public.ats_applications a
      WHERE e.tenant_id = NEW.tenant_id AND e.application_id = NEW.application_id AND e.version = NEW.version - 1
        AND a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id
        AND m.tenant_id = NEW.tenant_id AND m.application_id = NEW.application_id
        AND m.ended_at = e.created_at AND m.round = a.interview_round
        AND public.app_ats_can_interview(m.user_id)
        -- 배정이 끝난 사이 남의 평가를 읽었을 수 있는 HR은 되살리지 않는다(V8). 누가 되돌려도 같다.
        AND NOT (EXISTS (SELECT 1 FROM public.user_roles r
            WHERE r.tenant_id = m.tenant_id AND r.user_id = m.user_id AND r.role = 'hr')
          AND NOT EXISTS (SELECT 1 FROM public.ats_evaluations v
            WHERE v.tenant_id = m.tenant_id AND v.assignment_id = m.id)
          AND EXISTS (SELECT 1 FROM public.ats_evaluations v
            JOIN public.ats_interview_assignments o ON o.tenant_id = v.tenant_id AND o.id = v.assignment_id
            WHERE o.tenant_id = m.tenant_id AND o.application_id = m.application_id AND o.round = m.round));
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_application_events_end_interviews AFTER INSERT ON ats_application_events
  FOR EACH ROW EXECUTE FUNCTION end_ats_interviews();
--> statement-breakpoint
-- 면접관은 지원자가 지금 있는 면접의 배정만 쓴다.
CREATE OR REPLACE FUNCTION app_ats_my_assignments() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN public.app_is_system() IS NOT TRUE AND public.app_user_id() IS NOT NULL AND public.app_ats_actor()
    AND EXISTS (SELECT 1 FROM public.ats_interview_assignments m
      WHERE m.tenant_id = public.app_tenant_id() AND m.user_id = public.app_user_id() AND m.ended_at IS NULL)
    AND public.app_ats_can_interview(public.app_user_id()) THEN
    ARRAY(
      SELECT m.id FROM public.ats_interview_assignments m
      JOIN public.ats_applications a ON a.tenant_id = m.tenant_id AND a.id = m.application_id
      WHERE m.tenant_id = public.app_tenant_id() AND m.user_id = public.app_user_id()
        AND m.ended_at IS NULL AND a.status = 'received' AND a.interview_round = m.round)
    ELSE ARRAY[]::uuid[] END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_ats_my_interviews()
RETURNS TABLE (assignment_id uuid, application_id uuid, title text, round_name text, items_version integer, items jsonb, form jsonb,
  assigned_at timestamptz, submitted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, m.application_id, p.title, (SELECT s ->> 'name' FROM public.ats_posting_stages t, jsonb_array_elements(t.stages) s
      WHERE t.tenant_id = m.tenant_id AND t.posting_id = m.posting_id AND (s ->> 'round')::integer = m.round), n.items_version,
    (SELECT coalesce(jsonb_agg(i.value - 'skip' ORDER BY i.ordinality), '[]'::jsonb)
      FROM jsonb_array_elements(n.items) WITH ORDINALITY AS i(value, ordinality)
      WHERE NOT coalesce(i.value -> 'skip', '[]'::jsonb) @> to_jsonb(m.round)),
    r.content -> 'form', m.assigned_at, e.submitted_at
  FROM public.ats_interview_assignments m
  JOIN public.ats_applications a ON a.tenant_id = m.tenant_id AND a.id = m.application_id
  JOIN public.ats_postings p ON p.tenant_id = m.tenant_id AND p.id = m.posting_id
  JOIN public.ats_interview_plans n ON n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id
  LEFT JOIN public.ats_posting_revisions r ON r.tenant_id = a.tenant_id AND r.posting_id = a.posting_id
    AND r.version = a.posting_version
  LEFT JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
  WHERE m.tenant_id = public.app_tenant_id() AND m.id = ANY ((SELECT public.app_ats_my_assignments())::uuid[])
  ORDER BY e.submitted_at NULLS FIRST, m.assigned_at, m.id
$$;
--> statement-breakpoint
-- 면접 이름과 순서는 전형 단계가 정한다. 평가 항목은 첫 평가 뒤 잠근다.
CREATE OR REPLACE FUNCTION check_ats_interview_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id()
    OR (NEW.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '면접 기준을 정할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
    NEW.items_version := 1;
  ELSE
    -- 배정과 평가는 이 줄을 공유 잠금으로 잡으므로, 여기서는 먼저 끝난 배정과 평가가 모두 보인다.
    IF NEW.posting_id <> OLD.posting_id OR NEW.version <> OLD.version + 1
      OR EXISTS (SELECT 1 FROM public.ats_evaluations e
        WHERE e.tenant_id = OLD.tenant_id AND e.posting_id = OLD.posting_id) THEN
      RAISE EXCEPTION '평가가 나온 뒤에는 면접 기준을 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.items_version := OLD.items_version + (NEW.items IS DISTINCT FROM OLD.items)::integer;
  END IF;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_ats_interview_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
      RAISE EXCEPTION '면접관을 배정할 권한이 없습니다.' USING ERRCODE = '42501';
    END IF;
    IF (NEW.id, NEW.tenant_id, NEW.posting_id, NEW.application_id, NEW.round, NEW.user_id)
      IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.posting_id, OLD.application_id, OLD.round, OLD.user_id)
      OR (NEW.ended_at IS NULL) = (OLD.ended_at IS NULL) THEN
      RAISE EXCEPTION '배정은 끝내거나 되살리는 것만 할 수 있습니다.' USING ERRCODE = '23514';
    END IF;
    IF NEW.ended_at IS NOT NULL THEN
      NEW.ended_at := now();
      NEW.ended_by := public.app_user_id();
      NEW.assigned_at := OLD.assigned_at;
      NEW.assigned_by := OLD.assigned_by;
      RETURN NEW;
    END IF;
  END IF;
  -- 배정하는 사이 단계가 바뀌지 않게 잡아 둔다. 단계 이동과 같은 순서(지원서 → 배정)로 잠근다.
  SELECT * INTO a FROM public.ats_applications x
    WHERE x.tenant_id = public.app_tenant_id() AND x.id = NEW.application_id FOR SHARE;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR a.id IS NULL
    OR (a.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '면접관을 배정할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.ats_interview_plans n
    WHERE n.tenant_id = a.tenant_id AND n.posting_id = a.posting_id FOR SHARE;
  IF NOT FOUND OR a.status <> 'received' OR a.interview_round IS DISTINCT FROM NEW.round
    OR NOT public.app_ats_can_interview(NEW.user_id) THEN
    RAISE EXCEPTION '지금은 이 면접관을 배정할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  -- 맡은 HR은 평가를 모두 볼 수 있다. 평가를 읽은 뒤 자신을 배정(되살리기 포함)해 평가하지 못하게 한다(V8).
  -- 지금 살아 있는 자기 배정은 화면에서 다른 평가를 감추고 있으므로 그대로 둔다.
  IF NEW.user_id = public.app_user_id()
    AND EXISTS (SELECT 1 FROM public.ats_interview_assignments m
      JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
      WHERE m.tenant_id = a.tenant_id AND m.application_id = a.id AND m.round = NEW.round
        AND m.user_id <> NEW.user_id)
    AND NOT EXISTS (SELECT 1 FROM public.ats_interview_assignments m
      LEFT JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
      WHERE m.tenant_id = a.tenant_id AND m.application_id = a.id AND m.round = NEW.round
        AND m.user_id = NEW.user_id AND (m.ended_at IS NULL OR e.assignment_id IS NOT NULL)) THEN
    RAISE EXCEPTION '이미 낸 평가가 있는 면접에는 자신을 배정할 수 없습니다.'
      USING ERRCODE = '23514', CONSTRAINT = 'ats_interview_read_first';
  END IF;
  NEW.posting_id := a.posting_id;
  NEW.assigned_by := public.app_user_id();
  NEW.assigned_at := now();
  NEW.ended_by := NULL;
  NEW.ended_at := NULL;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER TABLE ats_interview_plans DROP COLUMN rounds;
--> statement-breakpoint
REVOKE ALL ON FUNCTION add_ats_posting_stages(), check_ats_posting_stages() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ats_posting_stages FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_posting_stages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_posting_stages TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_posting_stages AS RESTRICTIVE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
GRANT SELECT, UPDATE (stages, version) ON ats_posting_stages TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_posting_stages TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_posting_stages FOR SELECT TO operator_archive_check_owner USING (true);
