-- 2-3h-3 면접관 자동 배정·교체와 평가 항목 바꾸기(PRD 5.2 v1.30.114, N8~N10, N15, M1~M7).
-- 공고(포지션)의 면접마다 정해 둔 면접관. 지원자가 그 면접으로 오면 배정된다. 바꿔도 이미 있는 지원자의 배정은 그대로다(M1).
CREATE TABLE ats_posting_interviewers (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  round integer NOT NULL CHECK (round BETWEEN 1 AND 99),
  user_id uuid NOT NULL,
  added_by uuid,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, posting_id, round, user_id),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, added_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 지원자 한 명의 면접관을 바꾼 기록. 넣으면 배정이 함께 바뀐다.
-- replace: 다른 직원에게 넘김, leave: 대신할 사람 없이 빠짐, schedule: 혼자라 빠질 수 없어 일정 조율을 부탁함(M4).
CREATE TABLE ats_interviewer_changes (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  assignment_id uuid NOT NULL,
  posting_id uuid NOT NULL,
  application_id uuid NOT NULL,
  round integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('replace', 'leave', 'schedule')),
  from_user uuid NOT NULL,
  to_user uuid,
  -- 이유는 채용 키로 암호화한다. 맡은 HR만 읽는다.
  reason jsonb NOT NULL CHECK (jsonb_typeof(reason) = 'object' AND pg_column_size(reason) <= 20000),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- 맡은 HR이 확인한 때
  seen_by uuid,
  seen_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((kind = 'replace') = (to_user IS NOT NULL)),
  FOREIGN KEY (tenant_id, assignment_id) REFERENCES ats_interview_assignments(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id),
  FOREIGN KEY (tenant_id, application_id) REFERENCES ats_applications(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, from_user) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, to_user) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, seen_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX ats_interviewer_changes_unseen ON ats_interviewer_changes (tenant_id, posting_id) WHERE seen_at IS NULL;
--> statement-breakpoint
-- 평가 항목의 지난 내용. 이미 낸 평가는 낼 때의 항목으로 보인다(N10).
CREATE TABLE ats_interview_plan_revisions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  items_version integer NOT NULL,
  items jsonb NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- 바꾼 사람이 아닌 맡은 HR이 확인한 때
  seen_by uuid,
  seen_at timestamptz,
  PRIMARY KEY (tenant_id, posting_id, items_version),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, seen_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 이 기능이 생기기 전에 바뀐 것은 알리지 않는다.
INSERT INTO ats_interview_plan_revisions (tenant_id, posting_id, items_version, items, created_by, created_at, seen_at)
SELECT tenant_id, posting_id, items_version, items, updated_by, updated_at, now() FROM ats_interview_plans;
--> statement-breakpoint
-- 옛 항목으로 쓰던 평가는 새 항목으로 다시 쓴다(M6).
DELETE FROM ats_evaluation_drafts d USING ats_interview_assignments m, ats_interview_plans n
WHERE m.tenant_id = d.tenant_id AND m.id = d.assignment_id
  AND n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id AND n.items_version <> d.items_version;
--> statement-breakpoint
-- 면접관이 지원서를 마지막으로 연 때. 새 배정과 그 뒤에 바뀐 항목을 메인 화면에 알린다(M7).
ALTER TABLE ats_interview_assignments ADD COLUMN seen_at timestamptz;
--> statement-breakpoint
-- 그 면접에서 쓰는 항목. 어느 면접에서 쓰는지(skip)는 뺀다.
CREATE FUNCTION app_ats_round_items(p_items jsonb, p_round integer) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(i.value - 'skip' ORDER BY i.ordinality), '[]'::jsonb)
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS i(value, ordinality)
  WHERE NOT coalesce(i.value -> 'skip', '[]'::jsonb) @> to_jsonb(p_round)
$$;
--> statement-breakpoint
-- 그 면접의 항목이 지금 내용이 된 버전. 다른 면접의 항목만 바뀌면 그대로라 쓰던 평가를 지우지 않는다.
CREATE FUNCTION app_ats_round_version(p_tenant uuid, p_posting uuid, p_round integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(max(r.items_version) FILTER (WHERE public.app_ats_round_items(r.items, p_round)
      IS DISTINCT FROM public.app_ats_round_items(n.items, p_round)), min(r.items_version) - 1) + 1
  FROM public.ats_interview_plans n
  JOIN public.ats_interview_plan_revisions r ON r.tenant_id = n.tenant_id AND r.posting_id = n.posting_id
  WHERE n.tenant_id = p_tenant AND n.posting_id = p_posting
$$;
--> statement-breakpoint
-- 배정이 끝난 사이 남의 평가를 읽었을 수 있는 HR(V8). 자기 평가를 이미 냈으면 해당하지 않는다.
CREATE FUNCTION app_ats_read_first(p_tenant uuid, p_application uuid, p_round integer, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles r
      WHERE r.tenant_id = p_tenant AND r.user_id = p_user AND r.role = 'hr')
    AND coalesce(bool_or(m.user_id <> p_user) AND NOT bool_or(m.user_id = p_user), false)
  FROM public.ats_evaluations v
  JOIN public.ats_interview_assignments m ON m.tenant_id = v.tenant_id AND m.id = v.assignment_id
  WHERE m.tenant_id = p_tenant AND m.application_id = p_application AND m.round = p_round
$$;
--> statement-breakpoint
CREATE FUNCTION check_ats_posting_interviewer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id()
    OR (NEW.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '면접관을 정할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  -- 정하는 사이 단계가 지워지거나 지원자가 옮겨 오지 않게 잡아 둔다. 이동은 이 줄을 공유 잠금으로 잡는다.
  PERFORM 1 FROM public.ats_posting_stages t
    WHERE t.tenant_id = NEW.tenant_id AND t.posting_id = NEW.posting_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.ats_posting_stages t, jsonb_array_elements(t.stages) s
      WHERE t.tenant_id = NEW.tenant_id AND t.posting_id = NEW.posting_id
        AND NOT s ? 'retired' AND (s ->> 'round')::integer = NEW.round)
    OR EXISTS (SELECT 1 FROM public.ats_postings p
      WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.posting_id AND p.status = 'ended')
    OR public.app_ats_can_interview(NEW.user_id) IS NOT TRUE
    OR (SELECT count(*) FROM public.ats_posting_interviewers x WHERE x.tenant_id = NEW.tenant_id
      AND x.posting_id = NEW.posting_id AND x.round = NEW.round) >= 10 THEN
    RAISE EXCEPTION '지금은 이 면접관을 정할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  NEW.added_by := public.app_user_id();
  NEW.added_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_posting_interviewers_check BEFORE INSERT ON ats_posting_interviewers
  FOR EACH ROW EXECUTE FUNCTION check_ats_posting_interviewer();
--> statement-breakpoint
-- 지운 면접의 면접관 명단은 함께 지운다.
CREATE FUNCTION drop_ats_posting_interviewers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.ats_posting_interviewers x
    WHERE x.tenant_id = NEW.tenant_id AND x.posting_id = NEW.posting_id
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.stages) s
        WHERE NOT s ? 'retired' AND (s ->> 'round')::integer = x.round);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_posting_stages_drop_interviewers AFTER UPDATE ON ats_posting_stages
  FOR EACH ROW EXECUTE FUNCTION drop_ats_posting_interviewers();
--> statement-breakpoint
-- 단계를 옮기면 살아 있는 배정이 모두 끝나고, 옮긴 면접에 정해 둔 면접관을 배정한다(N8).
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
        AND NOT public.app_ats_read_first(m.tenant_id, m.application_id, m.round, m.user_id);
  ELSE
    -- 휴직·퇴사한 면접관은 빼고 배정한다(M2). 평가 항목을 정하지 않은 공고는 배정하지 않는다.
    INSERT INTO public.ats_interview_assignments (tenant_id, posting_id, application_id, round, user_id)
      SELECT a.tenant_id, a.posting_id, a.id, x.round, x.user_id
      FROM public.ats_applications a
      JOIN public.ats_interview_plans n ON n.tenant_id = a.tenant_id AND n.posting_id = a.posting_id
      JOIN public.ats_posting_interviewers x ON x.tenant_id = a.tenant_id AND x.posting_id = a.posting_id
        AND x.round = a.interview_round
      WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id
        AND public.app_ats_can_interview(x.user_id)
        AND NOT public.app_ats_read_first(a.tenant_id, a.id, x.round, x.user_id)
      ORDER BY x.user_id
      ON CONFLICT (tenant_id, application_id, round, user_id) DO UPDATE SET ended_at = NULL
        WHERE ats_interview_assignments.ended_at IS NOT NULL;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- 배정은 맡은 HR이 하거나, 면접관이 남긴 교체 기록(같은 트랜잭션)이 한다.
CREATE OR REPLACE FUNCTION check_ats_interview_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
  v_allowed boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- 지원서를 연 때만 남긴다. app_user에게는 이 칸을 고칠 권한이 없고 app_ats_mark_interview_seen만 쓴다.
    IF to_jsonb(NEW) - 'seen_at' = to_jsonb(OLD) - 'seen_at' THEN RETURN NEW; END IF;
  END IF;
  v_allowed := coalesce(NEW.posting_id = ANY (public.app_ats_review_postings()), false)
    OR EXISTS (SELECT 1 FROM public.ats_interviewer_changes c
      WHERE c.tenant_id = public.app_tenant_id() AND c.application_id = NEW.application_id AND c.round = NEW.round
        AND c.kind <> 'schedule' AND c.created_by = public.app_user_id() AND c.created_at = now()
        AND NEW.user_id = CASE WHEN NEW.ended_at IS NULL THEN c.to_user ELSE c.from_user END);
  IF v_allowed IS NOT TRUE OR NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() THEN
    RAISE EXCEPTION '면접관을 배정할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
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
  IF a.id IS NULL OR a.posting_id IS DISTINCT FROM NEW.posting_id THEN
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
  NEW.assigned_by := public.app_user_id();
  NEW.assigned_at := now();
  NEW.ended_by := NULL;
  NEW.ended_at := NULL;
  NEW.seen_at := NULL;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 배정된 본인이나 맡은 HR이, 평가를 쓰기 전에만 바꾼다(M4, M5).
CREATE FUNCTION check_ats_interviewer_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  m public.ats_interview_assignments;
  a public.ats_applications;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.seen_at IS NOT NULL OR (OLD.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE
      OR to_jsonb(NEW) - 'seen_at' IS DISTINCT FROM to_jsonb(OLD) - 'seen_at' OR NEW.seen_at IS NULL THEN
      RAISE EXCEPTION '확인만 할 수 있습니다.' USING ERRCODE = '42501';
    END IF;
    NEW.seen_at := now();
    NEW.seen_by := public.app_user_id();
    RETURN NEW;
  END IF;
  SELECT * INTO m FROM public.ats_interview_assignments x
    WHERE x.tenant_id = public.app_tenant_id() AND x.id = NEW.assignment_id;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR m.id IS NULL
    OR (m.id = ANY (public.app_ats_my_assignments()) OR m.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '면접관을 바꿀 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  -- 두 명이 함께 빠져 아무도 남지 않는 일을 막으려고 지원자마다 한 번에 하나씩 처리한다.
  -- 단계 이동과 같은 순서(지원서 → 배정)로 잠근다. 임시 저장과 제출도 배정을 잠그므로 끝난 뒤의 상태가 보인다.
  SELECT * INTO a FROM public.ats_applications x
    WHERE x.tenant_id = m.tenant_id AND x.id = m.application_id FOR NO KEY UPDATE;
  SELECT * INTO m FROM public.ats_interview_assignments x
    WHERE x.tenant_id = m.tenant_id AND x.id = m.id FOR UPDATE;
  IF a.status <> 'received' OR m.ended_at IS NOT NULL OR a.interview_round IS DISTINCT FROM m.round THEN
    RAISE EXCEPTION '이미 끝난 배정입니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_change_ended';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ats_evaluations e WHERE e.tenant_id = m.tenant_id AND e.assignment_id = m.id)
    OR EXISTS (SELECT 1 FROM public.ats_evaluation_drafts d WHERE d.tenant_id = m.tenant_id AND d.assignment_id = m.id) THEN
    RAISE EXCEPTION '평가를 쓰기 시작한 뒤에는 바꿀 수 없습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_change_started';
  END IF;
  IF NEW.kind = 'leave' THEN
    -- HR이 남은 면접관의 배정을 끝내는 중이면 기다린다.
    PERFORM 1 FROM public.ats_interview_assignments o
      WHERE o.tenant_id = m.tenant_id AND o.application_id = m.application_id AND o.round = m.round
        AND o.id <> m.id AND o.ended_at IS NULL ORDER BY o.id FOR SHARE;
  END IF;
  IF NEW.kind = 'leave' AND NOT EXISTS (SELECT 1 FROM public.ats_interview_assignments o
      WHERE o.tenant_id = m.tenant_id AND o.application_id = m.application_id AND o.round = m.round
        AND o.id <> m.id AND o.ended_at IS NULL AND public.app_ats_can_interview(o.user_id)) THEN
    RAISE EXCEPTION '마지막 면접관은 빠질 수 없습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_change_last';
  END IF;
  IF NEW.kind = 'schedule' AND EXISTS (SELECT 1 FROM public.ats_interviewer_changes c
      WHERE c.tenant_id = m.tenant_id AND c.assignment_id = m.id AND c.kind = 'schedule' AND c.seen_at IS NULL) THEN
    RAISE EXCEPTION '이미 일정 조율을 부탁했습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_change_waiting';
  END IF;
  IF NEW.kind = 'replace' THEN
    IF public.app_ats_can_interview(NEW.to_user) IS NOT TRUE
      OR EXISTS (SELECT 1 FROM public.ats_interview_assignments o
        WHERE o.tenant_id = m.tenant_id AND o.application_id = m.application_id AND o.round = m.round
          AND o.user_id = NEW.to_user AND o.ended_at IS NULL) THEN
      RAISE EXCEPTION '이 직원에게 넘길 수 없습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_change_target';
    END IF;
    IF public.app_ats_read_first(m.tenant_id, m.application_id, m.round, NEW.to_user) THEN
      RAISE EXCEPTION '다른 평가를 읽었을 수 있는 HR입니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_interview_read_first';
    END IF;
  END IF;
  NEW.posting_id := m.posting_id;
  NEW.application_id := m.application_id;
  NEW.round := m.round;
  NEW.from_user := m.user_id;
  NEW.created_by := public.app_user_id();
  NEW.created_at := now();
  -- 맡은 HR이 남의 배정을 바꾼 것은 다시 알리지 않는다. 자신이 면접관이라 부탁한 것은 다른 HR에게 알린다.
  NEW.seen_at := NULL;
  NEW.seen_by := NULL;
  IF m.user_id IS DISTINCT FROM public.app_user_id() AND m.posting_id = ANY (public.app_ats_review_postings()) THEN
    NEW.seen_at := now();
    NEW.seen_by := public.app_user_id();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_interviewer_changes_check BEFORE INSERT OR UPDATE ON ats_interviewer_changes
  FOR EACH ROW EXECUTE FUNCTION check_ats_interviewer_change();
--> statement-breakpoint
CREATE FUNCTION apply_ats_interviewer_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.kind = 'schedule' THEN RETURN NULL; END IF;
  UPDATE public.ats_interview_assignments SET ended_at = now()
    WHERE tenant_id = NEW.tenant_id AND id = NEW.assignment_id;
  IF NEW.kind = 'replace' THEN
    INSERT INTO public.ats_interview_assignments (tenant_id, posting_id, application_id, round, user_id)
      VALUES (NEW.tenant_id, NEW.posting_id, NEW.application_id, NEW.round, NEW.to_user)
      ON CONFLICT (tenant_id, application_id, round, user_id) DO UPDATE SET ended_at = NULL;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_interviewer_changes_apply AFTER INSERT ON ats_interviewer_changes
  FOR EACH ROW EXECUTE FUNCTION apply_ats_interviewer_change();
--> statement-breakpoint
-- 평가가 나온 뒤에도 항목을 바꿀 수 있다(N10).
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
    IF NEW.posting_id <> OLD.posting_id OR NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION '면접 기준을 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.items_version := OLD.items_version + (NEW.items IS DISTINCT FROM OLD.items)::integer;
  END IF;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 바뀐 항목을 남기고, 항목이 바뀐 면접의 쓰던 평가를 지운다(M6).
-- 임시 저장은 기준 줄을 공유 잠금으로 잡으므로, 여기서는 먼저 끝난 저장이 모두 보인다.
CREATE FUNCTION keep_ats_interview_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.ats_interview_plan_revisions (tenant_id, posting_id, items_version, items, created_by)
    VALUES (NEW.tenant_id, NEW.posting_id, NEW.items_version, NEW.items, NEW.updated_by) ON CONFLICT DO NOTHING;
  DELETE FROM public.ats_evaluation_drafts d USING public.ats_interview_assignments m
    WHERE m.tenant_id = NEW.tenant_id AND m.posting_id = NEW.posting_id
      AND d.tenant_id = m.tenant_id AND d.assignment_id = m.id
      AND d.items_version <> public.app_ats_round_version(m.tenant_id, m.posting_id, m.round);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_interview_plans_keep AFTER INSERT OR UPDATE ON ats_interview_plans
  FOR EACH ROW EXECUTE FUNCTION keep_ats_interview_plan();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_ats_evaluation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  m public.ats_interview_assignments;
BEGIN
  -- 내는 사이 배정이 끝나지 않게 잡아 둔다.
  SELECT * INTO m FROM public.ats_interview_assignments x
    WHERE x.tenant_id = public.app_tenant_id() AND x.id = NEW.assignment_id FOR SHARE;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR m.id IS NULL OR m.ended_at IS NOT NULL
    OR public.app_is_system() OR public.app_user_id() IS DISTINCT FROM m.user_id
    OR public.app_ats_actor() IS NOT TRUE OR public.app_ats_can_interview(m.user_id) IS NOT TRUE THEN
    RAISE EXCEPTION '배정된 면접관만 평가할 수 있습니다.' USING ERRCODE = '42501';
  END IF;
  -- 쓰는 사이 그 면접의 항목이 바뀌었으면 받지 않는다. 내는 동안에도 바뀌지 않게 잡아 둔다.
  PERFORM 1 FROM public.ats_interview_plans n
    WHERE n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id FOR SHARE;
  IF NEW.items_version IS DISTINCT FROM public.app_ats_round_version(m.tenant_id, m.posting_id, m.round) THEN
    RAISE EXCEPTION '평가 항목이 바뀌었습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_evaluation_items_changed';
  END IF;
  NEW.posting_id := m.posting_id;
  NEW.submitted_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_ats_evaluation_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  m public.ats_interview_assignments;
BEGIN
  -- 평가 제출(공유 잠금)과 겹치면 한쪽이 기다린다. 낸 뒤에 임시 저장이 남지 않게 한다.
  -- 서비스는 INSERT ... ON CONFLICT로만 저장한다. 그래야 제출과 같은 순서(배정 → 기준 → 초안)로 잠가 교착이 없다.
  SELECT * INTO m FROM public.ats_interview_assignments x
    WHERE x.tenant_id = public.app_tenant_id() AND x.id = NEW.assignment_id FOR NO KEY UPDATE;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR m.id IS NULL OR m.ended_at IS NOT NULL
    OR public.app_is_system() OR public.app_user_id() IS DISTINCT FROM m.user_id
    OR public.app_ats_actor() IS NOT TRUE OR public.app_ats_can_interview(m.user_id) IS NOT TRUE THEN
    RAISE EXCEPTION '배정된 면접관만 평가할 수 있습니다.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ats_evaluations e
      WHERE e.tenant_id = m.tenant_id AND e.assignment_id = m.id) THEN
    RAISE EXCEPTION '이미 평가를 냈습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_evaluation_submitted';
  END IF;
  -- 지운 옛 항목의 초안이 다시 생기지 않게 한다.
  PERFORM 1 FROM public.ats_interview_plans n
    WHERE n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id FOR SHARE;
  IF NEW.items_version IS DISTINCT FROM public.app_ats_round_version(m.tenant_id, m.posting_id, m.round) THEN
    RAISE EXCEPTION '평가 항목이 바뀌었습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_evaluation_items_changed';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
  ELSIF NEW.assignment_id <> OLD.assignment_id OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION '그사이 다른 곳에서 임시 저장했습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_draft_stale';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
DROP FUNCTION app_ats_my_interviews();
--> statement-breakpoint
-- items_version은 자기 면접의 항목 버전이다. others는 함께 배정된, 지금 볼 수 있는 면접관 수다.
CREATE FUNCTION app_ats_my_interviews()
RETURNS TABLE (assignment_id uuid, application_id uuid, title text, round_name text, items_version integer, items jsonb, form jsonb,
  assigned_at timestamptz, submitted_at timestamptz, seen_at timestamptz, items_at timestamptz, started boolean, others integer,
  asked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, m.application_id, p.title, (SELECT s ->> 'name' FROM public.ats_posting_stages t, jsonb_array_elements(t.stages) s
      WHERE t.tenant_id = m.tenant_id AND t.posting_id = m.posting_id AND (s ->> 'round')::integer = m.round),
    v.items_version, public.app_ats_round_items(n.items, m.round),
    r.content -> 'form', m.assigned_at, e.submitted_at, m.seen_at, v.created_at,
    EXISTS (SELECT 1 FROM public.ats_evaluation_drafts d WHERE d.tenant_id = m.tenant_id AND d.assignment_id = m.id),
    (SELECT count(*)::integer FROM public.ats_interview_assignments o
      WHERE o.tenant_id = m.tenant_id AND o.application_id = m.application_id AND o.round = m.round
        AND o.id <> m.id AND o.ended_at IS NULL AND public.app_ats_can_interview(o.user_id)),
    EXISTS (SELECT 1 FROM public.ats_interviewer_changes c
      WHERE c.tenant_id = m.tenant_id AND c.assignment_id = m.id AND c.kind = 'schedule' AND c.seen_at IS NULL)
  FROM public.ats_interview_assignments m
  JOIN public.ats_applications a ON a.tenant_id = m.tenant_id AND a.id = m.application_id
  JOIN public.ats_postings p ON p.tenant_id = m.tenant_id AND p.id = m.posting_id
  JOIN public.ats_interview_plans n ON n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id
  JOIN public.ats_interview_plan_revisions v ON v.tenant_id = m.tenant_id AND v.posting_id = m.posting_id
    AND v.items_version = public.app_ats_round_version(m.tenant_id, m.posting_id, m.round)
  LEFT JOIN public.ats_posting_revisions r ON r.tenant_id = a.tenant_id AND r.posting_id = a.posting_id
    AND r.version = a.posting_version
  LEFT JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
  WHERE m.tenant_id = public.app_tenant_id() AND m.id = ANY ((SELECT public.app_ats_my_assignments())::uuid[])
  ORDER BY e.submitted_at NULLS FIRST, m.assigned_at, m.id
$$;
--> statement-breakpoint
CREATE FUNCTION app_ats_mark_interview_seen(p_assignment uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  UPDATE public.ats_interview_assignments SET seen_at = now()
  WHERE tenant_id = public.app_tenant_id() AND id = p_assignment
    AND id = ANY ((SELECT public.app_ats_my_assignments())::uuid[])
$$;
--> statement-breakpoint
-- 낸 평가마다 그때의 항목. 맡은 HR과, 자기 평가를 낸 동료 면접관만 읽는다(V8).
CREATE FUNCTION app_ats_evaluation_items(p_application uuid)
RETURNS TABLE (assignment_id uuid, items_version integer, items jsonb, current boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, e.items_version, public.app_ats_round_items(r.items, m.round),
    e.items_version = public.app_ats_round_version(m.tenant_id, m.posting_id, m.round)
  FROM public.ats_interview_assignments m
  JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
  JOIN public.ats_interview_plan_revisions r ON r.tenant_id = m.tenant_id AND r.posting_id = m.posting_id
    AND r.items_version = e.items_version
  WHERE m.tenant_id = public.app_tenant_id() AND m.application_id = p_application
    AND (m.posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])
      OR m.id = ANY ((SELECT public.app_ats_peer_evaluations())::uuid[]))
$$;
--> statement-breakpoint
-- 면접마다 지금 항목의 버전, 쓰던 평가와 낸 평가의 수. 항목을 바꾸기 전에 맡은 HR에게 알린다(M6).
CREATE FUNCTION app_ats_round_state(p_posting uuid)
RETURNS TABLE (round integer, items_version integer, drafts integer, submitted integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.round, public.app_ats_round_version(m.tenant_id, m.posting_id, m.round),
    count(d.assignment_id)::integer, count(e.assignment_id)::integer
  FROM public.ats_interview_assignments m
  LEFT JOIN public.ats_evaluation_drafts d ON d.tenant_id = m.tenant_id AND d.assignment_id = m.id
  LEFT JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
  WHERE m.tenant_id = public.app_tenant_id() AND m.posting_id = p_posting
    AND p_posting = ANY (public.app_ats_review_postings())
  GROUP BY m.tenant_id, m.posting_id, m.round
$$;
--> statement-breakpoint
DROP FUNCTION app_ats_find_interviewers(text);
--> statement-breakpoint
-- 면접관으로 고를 수 있는 직원의 이름·부서·직책(M3). 채용을 맡은 HR과 지금 배정된 면접관만 읽는다.
-- 조직도의 이름 표시 권한(app_org_diagram_people)은 바꾸지 않는다.
CREATE FUNCTION app_ats_interviewer_directory() RETURNS TABLE (user_id uuid, name text, org_id uuid, duty_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH s AS MATERIALIZED (
    SELECT x.* FROM public.app_emp_state(public.app_tenant_id(), public.app_today()) x
    WHERE cardinality(public.app_ats_review_postings()) > 0 OR cardinality(public.app_ats_my_assignments()) > 0
  )
  SELECT u.id, e.name, o.org_id, d.code_id
  FROM s active
  JOIN public.employees e ON e.tenant_id = public.app_tenant_id() AND e.id = active.employee_id AND e.registered
  JOIN public.users u ON u.tenant_id = e.tenant_id AND u.employee_id = e.id AND u.disabled_at IS NULL
  LEFT JOIN s o ON o.employee_id = e.id AND o.dimension = 'primary_org'
  LEFT JOIN s d ON d.employee_id = e.id AND d.dimension = 'duty'
  WHERE active.dimension = 'status' AND active.text_value = 'active'
  ORDER BY e.name, u.id
$$;
--> statement-breakpoint
-- 그 공고의 명단과 교체 기록에 나오는 사람의 이름, 지금 면접관을 할 수 있는지. 맡은 HR만 읽는다.
CREATE FUNCTION app_ats_posting_people(p_posting uuid) RETURNS TABLE (user_id uuid, name text, available boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT u.id, e.name, public.app_ats_can_interview(u.id)
  FROM public.users u LEFT JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id
  WHERE u.tenant_id = public.app_tenant_id() AND p_posting = ANY (public.app_ats_review_postings())
    AND u.id IN (
      SELECT x.user_id FROM public.ats_posting_interviewers x WHERE x.tenant_id = u.tenant_id AND x.posting_id = p_posting
      UNION SELECT unnest(ARRAY[c.from_user, c.to_user]) FROM public.ats_interviewer_changes c
        WHERE c.tenant_id = u.tenant_id AND c.posting_id = p_posting AND c.seen_at IS NULL)
$$;
--> statement-breakpoint
-- 맡은 공고마다 면접관에 관해 확인할 일(M2, M4, M7)
CREATE FUNCTION app_ats_interview_alerts()
RETURNS TABLE (posting_id uuid, title text, unassigned integer, changes integer, away integer, items integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p.id, p.title,
    (SELECT count(*)::integer FROM public.ats_applications a
      WHERE a.tenant_id = p.tenant_id AND a.posting_id = p.id AND a.status = 'received' AND a.interview_round IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.ats_interview_assignments m
          WHERE m.tenant_id = a.tenant_id AND m.application_id = a.id AND m.round = a.interview_round AND m.ended_at IS NULL)),
    (SELECT count(*)::integer FROM public.ats_interviewer_changes c
      WHERE c.tenant_id = p.tenant_id AND c.posting_id = p.id AND c.seen_at IS NULL),
    (SELECT count(*)::integer FROM (
      SELECT x.user_id FROM public.ats_posting_interviewers x WHERE x.tenant_id = p.tenant_id AND x.posting_id = p.id
      UNION SELECT m.user_id FROM public.ats_interview_assignments m
        JOIN public.ats_applications a ON a.tenant_id = m.tenant_id AND a.id = m.application_id AND a.interview_round = m.round
        WHERE m.tenant_id = p.tenant_id AND m.posting_id = p.id AND m.ended_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM public.ats_evaluations e WHERE e.tenant_id = m.tenant_id AND e.assignment_id = m.id)
    ) y WHERE NOT public.app_ats_can_interview(y.user_id)),
    -- 다른 HR이 바꾼 평가 항목(N10). 처음 정한 것은 알리지 않는다.
    (SELECT count(*)::integer FROM public.ats_interview_plan_revisions r
      WHERE r.tenant_id = p.tenant_id AND r.posting_id = p.id AND r.items_version > 1 AND r.seen_at IS NULL
        AND r.created_by IS DISTINCT FROM public.app_user_id())
  FROM public.ats_postings p
  WHERE p.tenant_id = public.app_tenant_id() AND p.status IN ('published', 'closed')
    AND p.id = ANY ((SELECT public.app_ats_review_postings())::uuid[])
$$;
--> statement-breakpoint
-- 화면에서 본 버전까지만 확인한다. 그사이 또 바뀐 것은 다시 알린다.
CREATE FUNCTION app_ats_confirm_items(p_posting uuid, p_version integer) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH done AS (
    UPDATE public.ats_interview_plan_revisions SET seen_at = now(), seen_by = public.app_user_id()
    WHERE tenant_id = public.app_tenant_id() AND posting_id = p_posting AND items_version BETWEEN 2 AND p_version AND seen_at IS NULL
      AND created_by IS DISTINCT FROM public.app_user_id() AND p_posting = ANY (public.app_ats_review_postings())
    RETURNING 1)
  SELECT count(*)::integer FROM done
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_ats_confirm_items(uuid, integer), app_ats_round_items(jsonb, integer), app_ats_round_version(uuid, uuid, integer),
  app_ats_read_first(uuid, uuid, integer, uuid), check_ats_posting_interviewer(), drop_ats_posting_interviewers(),
  check_ats_interviewer_change(), apply_ats_interviewer_change(), keep_ats_interview_plan(), app_ats_my_interviews(),
  app_ats_mark_interview_seen(uuid), app_ats_evaluation_items(uuid), app_ats_round_state(uuid),
  app_ats_interviewer_directory(), app_ats_posting_people(uuid), app_ats_interview_alerts() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_confirm_items(uuid, integer), app_ats_my_interviews(), app_ats_mark_interview_seen(uuid), app_ats_evaluation_items(uuid),
  app_ats_round_state(uuid), app_ats_interviewer_directory(), app_ats_posting_people(uuid), app_ats_interview_alerts() TO app_user;
--> statement-breakpoint
REVOKE ALL ON ats_posting_interviewers, ats_interviewer_changes, ats_interview_plan_revisions FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_posting_interviewers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_interviewer_changes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_interview_plan_revisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_posting_interviewers TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_interviewer_changes TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_interview_plan_revisions TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_posting_interviewers AS RESTRICTIVE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
-- 면접관은 자기 배정의 기록을 남기기만 하고 읽지 못한다.
CREATE POLICY actor_required ON ats_interviewer_changes AS RESTRICTIVE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])
    OR assignment_id = ANY ((SELECT public.app_ats_my_assignments())::uuid[]));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON ats_posting_interviewers TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (seen_at) ON ats_interviewer_changes TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_posting_interviewers, ats_interviewer_changes, ats_interview_plan_revisions TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_posting_interviewers FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_interviewer_changes FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_interview_plan_revisions FOR SELECT TO operator_archive_check_owner USING (true);
