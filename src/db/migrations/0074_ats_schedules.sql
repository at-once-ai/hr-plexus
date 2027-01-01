-- 2-3d-2 면접 시간: 면접관이 가능한 시간, 지원자에게 제안한 시간과 고른 시간(PRD 5.2 T4, 5.10 X2).
-- 면접관이 30분 칸으로 표시한 가능한 시간
CREATE TABLE ats_interview_hours (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  user_id uuid NOT NULL DEFAULT app_user_id(),
  starts_at timestamptz NOT NULL CHECK (extract(epoch FROM starts_at)::bigint % 900 = 0),
  PRIMARY KEY (tenant_id, user_id, starts_at),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 지원자 한 명에게 보낸 제안. 다시 제안하면 앞 제안은 canceled가 되고 그 링크는 끊긴다.
-- asked: 지원자가 다른 시간을 부탁함. 이미 고른 시간이 있으면 HR이 다시 제안할 때까지 그대로 잡아 둔다.
CREATE TABLE ats_schedules (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  application_id uuid NOT NULL,
  posting_id uuid NOT NULL,
  round integer NOT NULL,
  stage_version integer NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 30 AND 240 AND minutes % 30 = 0),
  -- 장소나 화상 주소와 안내 글. 암호화한 값만 둔다.
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND pg_column_size(sealed) <= 20000),
  reply_by timestamptz NOT NULL,
  link_hash text NOT NULL,
  mail text NOT NULL DEFAULT 'sending' CHECK (mail IN ('sending', 'sent', 'mocked', 'failed')),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'booked', 'asked', 'canceled')),
  starts_at timestamptz,
  ends_at timestamptz,
  ask jsonb CHECK (jsonb_typeof(ask) = 'object' AND pg_column_size(ask) <= 20000),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  -- 지원자가 고른 뒤 보낸 확인 메일의 결과
  booked_mail text CHECK (booked_mail IN ('sent', 'mocked', 'failed')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (link_hash),
  CHECK ((starts_at IS NULL) = (ends_at IS NULL)),
  CHECK (status <> 'booked' OR starts_at IS NOT NULL),
  CHECK (status <> 'asked' OR ask IS NOT NULL),
  FOREIGN KEY (tenant_id, application_id) REFERENCES ats_applications(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 한 단계에서 살아 있는 제안은 하나다.
CREATE UNIQUE INDEX ats_schedules_once ON ats_schedules (tenant_id, application_id, stage_version)
  WHERE status <> 'canceled';
--> statement-breakpoint
CREATE INDEX ats_schedules_time ON ats_schedules (tenant_id, starts_at) WHERE starts_at IS NOT NULL;
--> statement-breakpoint
CREATE TABLE ats_schedule_slots (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  schedule_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, schedule_id, starts_at),
  FOREIGN KEY (tenant_id, schedule_id) REFERENCES ats_schedules(tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
-- 면접 시간을 잡는 일은 회사마다 한 줄로 세운다. 줄을 고치기 전에 늘 이것부터 잠가 서로 기다리다 멈추지 않게 한다.
-- UPDATE·DELETE는 트리거보다 먼저 그 줄을 잠그므로, 서비스가 문장을 보내기 전에 직접 부른다.
CREATE FUNCTION app_ats_schedule_lock() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('ats-schedule:' || public.app_tenant_id()::text, 0))
$$;
--> statement-breakpoint
-- 지원자가 아직 그 단계에 있는 제안. 단계를 옮기면 고른 시간도 자리를 차지하지 않는다.
CREATE VIEW ats_live_schedules AS
  SELECT s.* FROM ats_schedules s
  JOIN ats_applications a ON a.tenant_id = s.tenant_id AND a.id = s.application_id
  WHERE s.status <> 'canceled' AND a.status = 'received' AND a.stage_version = s.stage_version;
--> statement-breakpoint
-- 그 시간을 다른 지원자가 이미 골랐는지. 같은 공고의 같은 면접이거나 면접관이 겹치면 같은 자리로 본다.
CREATE FUNCTION app_ats_slot_taken(p_tenant uuid, p_schedule uuid, p_start timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.ats_schedules s JOIN public.ats_live_schedules o
    ON o.tenant_id = s.tenant_id AND o.id <> s.id AND o.starts_at IS NOT NULL
      AND o.starts_at < p_start + make_interval(mins => s.minutes) AND o.ends_at > p_start
    WHERE s.tenant_id = p_tenant AND s.id = p_schedule
      AND ((o.posting_id = s.posting_id AND o.round = s.round)
        OR EXISTS (SELECT 1 FROM public.ats_interview_assignments m JOIN public.ats_interview_assignments n
          ON n.tenant_id = m.tenant_id AND n.user_id = m.user_id AND n.ended_at IS NULL
          WHERE m.tenant_id = s.tenant_id AND m.application_id = s.application_id AND m.round = s.round
            AND m.ended_at IS NULL AND n.application_id = o.application_id AND n.round = o.round)))
$$;
--> statement-breakpoint
-- 가능한 시간을 표시할 수 있는 사람: 지금 배정됐거나 공고의 면접관 명단에 있는 재직자
CREATE FUNCTION app_ats_keeps_hours() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system() IS NOT TRUE AND public.app_user_id() IS NOT NULL AND public.app_ats_actor()
    AND (EXISTS (SELECT 1 FROM public.ats_posting_interviewers x
        JOIN public.ats_postings p ON p.tenant_id = x.tenant_id AND p.id = x.posting_id AND p.status <> 'ended'
        WHERE x.tenant_id = public.app_tenant_id() AND x.user_id = public.app_user_id())
      OR EXISTS (SELECT 1 FROM public.ats_interview_assignments m
        WHERE m.tenant_id = public.app_tenant_id() AND m.user_id = public.app_user_id() AND m.ended_at IS NULL))
    AND public.app_ats_can_interview(public.app_user_id())
$$;
--> statement-breakpoint
-- 내가 면접관인 지원자에게 제안했거나 정해진 시간. 지원자 이름은 싣지 않는다.
CREATE FUNCTION app_ats_my_times()
RETURNS TABLE (assignment_id uuid, schedule_id uuid, starts_at timestamptz, ends_at timestamptz, booked boolean, sealed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH mine AS (
    SELECT m.id AS assignment, s.* FROM public.ats_interview_assignments m
    JOIN public.ats_live_schedules s ON s.tenant_id = m.tenant_id AND s.application_id = m.application_id AND s.round = m.round
    WHERE m.tenant_id = public.app_tenant_id() AND m.id = ANY ((SELECT public.app_ats_my_assignments())::uuid[]))
  SELECT x.assignment, x.id, x.starts_at, x.ends_at, true, x.sealed FROM mine x WHERE x.starts_at IS NOT NULL
  UNION ALL
  SELECT x.assignment, x.id, l.starts_at, l.starts_at + make_interval(mins => x.minutes), false, NULL::jsonb
  FROM mine x JOIN public.ats_schedule_slots l ON l.tenant_id = x.tenant_id AND l.schedule_id = x.id
  WHERE x.status = 'proposed' AND x.reply_by > now() AND l.starts_at > now()
$$;
--> statement-breakpoint
-- 제안했거나 정해진 시간은 면접관이 빼지 못한다. HR이 다시 제안하면 풀린다.
CREATE FUNCTION keep_ats_interview_hour() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM public.app_ats_schedule_lock();
  IF EXISTS (SELECT 1 FROM public.app_ats_my_times() t
    WHERE t.starts_at < OLD.starts_at + interval '30 minutes' AND t.ends_at > OLD.starts_at) THEN
    RAISE EXCEPTION '지원자에게 제안한 시간은 뺄 수 없습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_hour_used';
  END IF;
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_interview_hours_keep BEFORE DELETE ON ats_interview_hours
  FOR EACH ROW EXECUTE FUNCTION keep_ats_interview_hour();
--> statement-breakpoint
CREATE FUNCTION check_ats_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
  v_answer text[] := ARRAY['status', 'starts_at', 'ends_at', 'ask', 'answered_at', 'booked_mail'];
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() THEN
    RAISE EXCEPTION '면접 시간을 정할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  -- 지원자의 답. 링크를 확인하는 함수만 이 길로 온다.
  IF public.app_ats_intake() THEN
    -- 확인 메일이 나가는 사이 다른 시간을 부탁했어도 메일 결과는 남긴다.
    IF TG_OP = 'UPDATE' AND OLD.status = 'asked' AND to_jsonb(NEW) - 'booked_mail' = to_jsonb(OLD) - 'booked_mail' THEN
      RETURN NEW;
    END IF;
    IF TG_OP <> 'UPDATE' OR OLD.status NOT IN ('proposed', 'booked') OR NEW.status NOT IN ('booked', 'asked')
      OR to_jsonb(NEW) - v_answer IS DISTINCT FROM to_jsonb(OLD) - v_answer
      OR (OLD.starts_at IS NOT NULL AND NEW.starts_at IS DISTINCT FROM OLD.starts_at) THEN
      RAISE EXCEPTION '답할 수 없는 면접 시간입니다.' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> OLD.status THEN NEW.answered_at := now(); END IF;
    RETURN NEW;
  END IF;
  PERFORM public.app_ats_schedule_lock();
  -- 정하는 사이 단계가 바뀌지 않게 잡아 둔다.
  SELECT * INTO a FROM public.ats_applications x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.application_id FOR UPDATE;
  IF a.id IS NULL OR a.status <> 'received' OR public.app_user_id() IS NULL
    OR (a.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '면접 시간을 정할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- 단계 이동을 되돌리면 DB가 제안을 새 단계 번호로 옮긴다. app_user에게는 이 칸을 고칠 권한이 없다.
    IF NEW.stage_version = a.stage_version AND to_jsonb(NEW) - 'stage_version' = to_jsonb(OLD) - 'stage_version' THEN
      RETURN NEW;
    END IF;
    -- HR은 앞 제안을 거두거나 메일 결과를 적는 것만 한다.
    IF NOT ((NEW.status = 'canceled' AND OLD.status <> 'canceled' AND to_jsonb(NEW) - 'status' = to_jsonb(OLD) - 'status')
      OR (OLD.mail = 'sending' AND NEW.mail <> 'sending' AND to_jsonb(NEW) - 'mail' = to_jsonb(OLD) - 'mail')) THEN
      RAISE EXCEPTION '보낸 제안은 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF a.interview_round IS NULL OR NEW.round <> a.interview_round OR NEW.stage_version <> a.stage_version
    OR NEW.posting_id <> a.posting_id THEN
    RAISE EXCEPTION '그사이 단계가 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  IF NEW.status <> 'proposed' OR NEW.mail <> 'sending' OR NEW.starts_at IS NOT NULL OR NEW.ask IS NOT NULL
    OR NEW.reply_by <= now() OR NEW.reply_by > now() + interval '15 days' THEN
    RAISE EXCEPTION '제안할 수 없는 내용입니다.' USING ERRCODE = '23514';
  END IF;
  NEW.created_by := public.app_user_id();
  NEW.created_at := now();
  NEW.answered_at := NULL;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_schedules_check BEFORE INSERT OR UPDATE ON ats_schedules
  FOR EACH ROW EXECUTE FUNCTION check_ats_schedule();
--> statement-breakpoint
-- 잘못 옮긴 것을 되돌리면 면접관 배정처럼 제안과 정해진 시간도 되살린다. 그사이 다른 지원자가 같은 시간을
-- 골랐어도 지원자는 확인 메일을 갖고 있으므로 되살리고, HR 화면에서 겹친다고 알린다.
CREATE FUNCTION keep_ats_schedules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.ats_schedules s SET stage_version = a.stage_version
    FROM public.ats_applications a
    WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id AND a.status = 'received'
      AND s.tenant_id = a.tenant_id AND s.application_id = a.id AND s.round = a.interview_round
      AND s.stage_version = a.stage_version - 2 AND s.status <> 'canceled';
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_application_events_z_schedules AFTER INSERT ON ats_application_events
  FOR EACH ROW WHEN (NEW.undo) EXECUTE FUNCTION keep_ats_schedules();
--> statement-breakpoint
-- 시간은 제안을 만든 거래 안에서만 10개까지 넣는다.
CREATE FUNCTION check_ats_schedule_slot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  s public.ats_schedules;
BEGIN
  SELECT * INTO s FROM public.ats_schedules x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.schedule_id FOR UPDATE;
  IF s.id IS NULL OR s.status <> 'proposed' OR s.created_at <> now() OR s.created_by IS DISTINCT FROM public.app_user_id()
    OR NEW.starts_at <= now() OR NEW.starts_at > now() + interval '90 days'
    OR extract(epoch FROM NEW.starts_at)::bigint % 300 <> 0
    OR (SELECT count(*) FROM public.ats_schedule_slots l WHERE l.tenant_id = s.tenant_id AND l.schedule_id = s.id) >= 10 THEN
    RAISE EXCEPTION '제안할 수 없는 시간입니다.' USING ERRCODE = '23514';
  END IF;
  -- 지원자에게 보이지 않을 시간은 처음부터 보내지 않는다.
  IF public.app_ats_slot_taken(s.tenant_id, s.id, NEW.starts_at) THEN
    RAISE EXCEPTION '다른 면접이 있는 시간입니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_slot_taken';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_schedule_slots_check BEFORE INSERT ON ats_schedule_slots
  FOR EACH ROW EXECUTE FUNCTION check_ats_schedule_slot();
--> statement-breakpoint
-- HR이 시간을 고를 때 보는 것: 이 면접에 배정된 사람의 가능한 시간과 이미 정해진 면접. 다른 공고의 내용은 시간만 나온다.
CREATE FUNCTION app_ats_round_hours(p_posting uuid, p_round integer)
RETURNS TABLE (user_id uuid, starts_at timestamptz, ends_at timestamptz, application_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH staff AS (SELECT DISTINCT m.user_id FROM public.ats_interview_assignments m
    WHERE m.tenant_id = public.app_tenant_id() AND m.posting_id = p_posting AND m.round = p_round AND m.ended_at IS NULL
      AND p_posting = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  SELECT h.user_id, h.starts_at, NULL::timestamptz, NULL::uuid FROM public.ats_interview_hours h JOIN staff s ON s.user_id = h.user_id
    WHERE h.tenant_id = public.app_tenant_id() AND h.starts_at > now() AND h.starts_at < now() + interval '60 days'
      -- 휴직·퇴사한 면접관이 전에 표시한 시간은 쓰지 않는다.
      AND public.app_ats_can_interview(h.user_id)
  UNION ALL
  SELECT DISTINCT s.user_id, o.starts_at, o.ends_at, CASE WHEN o.posting_id = p_posting THEN o.application_id END
    FROM staff s JOIN public.ats_interview_assignments m ON m.tenant_id = public.app_tenant_id() AND m.user_id = s.user_id AND m.ended_at IS NULL
    JOIN public.ats_live_schedules o ON o.tenant_id = m.tenant_id AND o.application_id = m.application_id AND o.round = m.round
    WHERE o.ends_at > now()
  UNION ALL
  -- 같은 면접은 면접관이 달라도 한 시간에 한 명이다.
  SELECT NULL::uuid, o.starts_at, o.ends_at, o.application_id FROM public.ats_live_schedules o
    WHERE o.tenant_id = public.app_tenant_id() AND o.posting_id = p_posting AND o.round = p_round AND o.ends_at > now()
      AND p_posting = ANY ((SELECT public.app_ats_review_postings())::uuid[])
$$;
--> statement-breakpoint
-- 아래 네 함수는 로그인하지 않은 지원자가 링크 값(해시)으로만 쓴다.
CREATE FUNCTION app_ats_schedule_tenant(p_hash text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT s.tenant_id FROM public.ats_schedules s JOIN public.tenants t ON t.id = s.tenant_id
  WHERE s.link_hash = p_hash AND s.status <> 'canceled' AND t.archived_at IS NULL
$$;
--> statement-breakpoint
-- 고를 수 있는 시간만 내보낸다. 면접관과 다른 지원자는 싣지 않는다.
CREATE FUNCTION app_ats_schedule_view(p_hash text)
RETURNS TABLE (id uuid, application_id uuid, title text, round integer, round_name text, minutes integer, sealed jsonb, reply_by timestamptz,
  status text, starts_at timestamptz, slots timestamptz[], applicant jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT s.id, s.application_id, p.title, s.round, (SELECT g ->> 'name' FROM public.ats_posting_stages t, jsonb_array_elements(t.stages) g
      WHERE t.tenant_id = s.tenant_id AND t.posting_id = s.posting_id AND (g ->> 'round')::integer = s.round),
    s.minutes, s.sealed, s.reply_by, s.status, s.starts_at,
    CASE WHEN s.status = 'proposed' AND s.reply_by > now() THEN
      ARRAY(SELECT l.starts_at FROM public.ats_schedule_slots l WHERE l.tenant_id = s.tenant_id AND l.schedule_id = s.id
        AND l.starts_at > now() AND NOT public.app_ats_slot_taken(s.tenant_id, s.id, l.starts_at) ORDER BY l.starts_at)
      ELSE ARRAY[]::timestamptz[] END,
    a.sealed
  FROM public.ats_live_schedules s
  JOIN public.ats_postings p ON p.tenant_id = s.tenant_id AND p.id = s.posting_id
  JOIN public.ats_applications a ON a.tenant_id = s.tenant_id AND a.id = s.application_id
  WHERE public.app_ats_intake() AND s.tenant_id = public.app_tenant_id() AND s.link_hash = p_hash
$$;
--> statement-breakpoint
-- p_start가 있으면 그 시간을 고르고, 없으면 p_ask(암호화한 글)로 다른 시간을 부탁한다.
CREATE FUNCTION app_ats_schedule_answer(p_hash text, p_start timestamptz, p_ask jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  s public.ats_schedules;
  a public.ats_applications;
BEGIN
  IF public.app_ats_intake() IS NOT TRUE THEN
    RAISE EXCEPTION '답할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.ats_schedules x WHERE x.tenant_id = public.app_tenant_id() AND x.link_hash = p_hash;
  IF s.id IS NULL THEN RETURN 'gone'; END IF;
  -- HR의 처리와 같은 순서로 잠근다: 회사의 면접 시간 → 지원서 → 제안
  PERFORM public.app_ats_schedule_lock();
  SELECT * INTO a FROM public.ats_applications x WHERE x.tenant_id = s.tenant_id AND x.id = s.application_id FOR UPDATE;
  SELECT * INTO s FROM public.ats_schedules x WHERE x.tenant_id = s.tenant_id AND x.id = s.id FOR UPDATE;
  IF s.id IS NULL OR s.status = 'canceled' OR a.status <> 'received' OR a.stage_version <> s.stage_version THEN RETURN 'gone'; END IF;
  IF p_start IS NULL THEN
    IF p_ask IS NULL OR s.status = 'asked' OR s.starts_at <= clock_timestamp() THEN RETURN 'done'; END IF;
    UPDATE public.ats_schedules SET status = 'asked', ask = p_ask WHERE tenant_id = s.tenant_id AND id = s.id;
    RETURN 'ok';
  END IF;
  -- 같은 시간을 다시 누르면 같은 결과를 보여 준다.
  IF s.status = 'booked' AND s.starts_at = p_start THEN RETURN 'same'; END IF;
  IF s.status <> 'proposed' THEN RETURN 'done'; END IF;
  IF s.reply_by <= clock_timestamp() THEN RETURN 'late'; END IF;
  IF p_start <= clock_timestamp() OR NOT EXISTS (SELECT 1 FROM public.ats_schedule_slots l
      WHERE l.tenant_id = s.tenant_id AND l.schedule_id = s.id AND l.starts_at = p_start)
    OR public.app_ats_slot_taken(s.tenant_id, s.id, p_start) THEN RETURN 'taken'; END IF;
  UPDATE public.ats_schedules SET status = 'booked', starts_at = p_start, ends_at = p_start + make_interval(mins => s.minutes)
    WHERE tenant_id = s.tenant_id AND id = s.id;
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- 확인 메일이 나갔는지 HR이 볼 수 있게 남긴다.
CREATE FUNCTION app_ats_schedule_mailed(p_hash text, p_result text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_ats_intake() IS NOT TRUE THEN
    RAISE EXCEPTION '남길 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.app_ats_schedule_lock();
  UPDATE public.ats_schedules SET booked_mail = p_result
    WHERE tenant_id = public.app_tenant_id() AND link_hash = p_hash AND starts_at IS NOT NULL AND booked_mail IS NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION keep_ats_schedules(), app_ats_schedule_mailed(text, text), app_ats_schedule_lock(), app_ats_slot_taken(uuid, uuid, timestamptz), app_ats_keeps_hours(),
  app_ats_my_times(), keep_ats_interview_hour(), check_ats_schedule(), check_ats_schedule_slot(),
  app_ats_round_hours(uuid, integer), app_ats_schedule_tenant(text), app_ats_schedule_view(text),
  app_ats_schedule_answer(text, timestamptz, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_schedule_lock(), app_ats_keeps_hours(), app_ats_my_times(), app_ats_round_hours(uuid, integer),
  app_ats_schedule_view(text), app_ats_schedule_answer(text, timestamptz, jsonb), app_ats_schedule_mailed(text, text) TO app_user;
--> statement-breakpoint
REVOKE ALL ON ats_interview_hours, ats_schedules, ats_schedule_slots, ats_live_schedules FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_interview_hours ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_schedules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_schedule_slots ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY own_hours ON ats_interview_hours TO app_user
  USING (tenant_id = public.app_tenant_id() AND user_id = public.app_user_id() AND (SELECT public.app_ats_keeps_hours()))
  WITH CHECK (tenant_id = public.app_tenant_id() AND user_id = public.app_user_id() AND (SELECT public.app_ats_keeps_hours()));
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_schedules TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_schedules AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_actor_ok()) AND posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK ((SELECT public.app_actor_ok()) AND posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
CREATE POLICY own_schedules ON ats_schedule_slots TO app_user
  USING (tenant_id = public.app_tenant_id() AND EXISTS (SELECT 1 FROM public.ats_schedules s WHERE s.id = schedule_id))
  WITH CHECK (tenant_id = public.app_tenant_id() AND EXISTS (SELECT 1 FROM public.ats_schedules s WHERE s.id = schedule_id));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON ats_interview_hours TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (status, mail) ON ats_schedules TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON ats_schedule_slots TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_interview_hours, ats_schedules, ats_schedule_slots TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_interview_hours FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_schedules FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_schedule_slots FOR SELECT TO operator_archive_check_owner USING (true);
