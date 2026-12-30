-- 2-3c-2 면접 차수·평가 항목·면접관 배정·평가(PRD 5.2 R3·R5·R9, V1~V9).
-- 면접관은 배정이 살아 있는 지원자만 읽는다. 지원자가 면접 단계를 벗어나면 배정이 끝나고, 재직이 아니면 읽지 못한다.
CREATE TABLE ats_interview_plans (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  rounds text[] NOT NULL CHECK (cardinality(rounds) BETWEEN 1 AND 5),
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 10
    AND pg_column_size(items) <= 20000),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  -- 평가 항목이 실제로 달라질 때만 오른다. 면접 이름만 고치면 쓰던 평가를 받는다.
  items_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, posting_id),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE TABLE ats_interview_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  application_id uuid NOT NULL,
  round integer NOT NULL CHECK (round BETWEEN 1 AND 5),
  user_id uuid NOT NULL,
  assigned_by uuid,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  ended_by uuid,
  ended_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  -- 다시 배정하면 같은 줄을 되살린다. 한 사람이 같은 차수를 두 번 평가하지 않는다.
  UNIQUE (tenant_id, application_id, round, user_id),
  FOREIGN KEY (tenant_id, application_id) REFERENCES ats_applications(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, ended_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX ats_interview_assignments_user ON ats_interview_assignments (tenant_id, user_id) WHERE ended_at IS NULL;
--> statement-breakpoint
CREATE TABLE ats_evaluations (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  assignment_id uuid NOT NULL,
  posting_id uuid NOT NULL,
  -- 면접관이 보고 쓴 평가 항목의 버전
  items_version integer NOT NULL,
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND pg_column_size(sealed) <= 200000),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, assignment_id),
  FOREIGN KEY (tenant_id, assignment_id) REFERENCES ats_interview_assignments(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id)
);
--> statement-breakpoint
-- 면접관이 될 수 있는 계정: 재직 중인 사원과 이어진, 중지되지 않은 계정
CREATE FUNCTION app_ats_can_interview(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.users u
    JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id AND e.registered
    WHERE u.tenant_id = public.app_tenant_id() AND u.id = p_user AND u.disabled_at IS NULL
      AND EXISTS (SELECT 1 FROM public.app_emp_state(u.tenant_id, public.app_today(), u.employee_id) s
        WHERE s.dimension = 'status' AND s.text_value = 'active'))
$$;
--> statement-breakpoint
-- 지금 로그인한 면접관에게 살아 있는 배정. 휴직하면 바로 비고, 복직하면 다시 보인다(V5).
-- 모든 화면의 메뉴가 부르므로 재직 확인은 배정이 있는 사람만 한다.
CREATE FUNCTION app_ats_my_assignments() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN public.app_is_system() IS NOT TRUE AND public.app_user_id() IS NOT NULL AND public.app_ats_actor()
    AND EXISTS (SELECT 1 FROM public.ats_interview_assignments m
      WHERE m.tenant_id = public.app_tenant_id() AND m.user_id = public.app_user_id() AND m.ended_at IS NULL)
    AND public.app_ats_can_interview(public.app_user_id()) THEN
    ARRAY(
      SELECT m.id FROM public.ats_interview_assignments m
      JOIN public.ats_applications a ON a.tenant_id = m.tenant_id AND a.id = m.application_id
      WHERE m.tenant_id = public.app_tenant_id() AND m.user_id = public.app_user_id()
        AND m.ended_at IS NULL AND a.status = 'received' AND a.stage = 'interview')
    ELSE ARRAY[]::uuid[] END
$$;
--> statement-breakpoint
CREATE FUNCTION app_ats_interview_applications() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT ARRAY(SELECT DISTINCT m.application_id FROM public.ats_interview_assignments m
    WHERE m.tenant_id = public.app_tenant_id() AND m.id = ANY ((SELECT public.app_ats_my_assignments())::uuid[]))
$$;
--> statement-breakpoint
-- 면접관이 읽을 수 있는 평가: 자기 평가를 낸 지원자·차수의 평가(V8)
CREATE FUNCTION app_ats_peer_evaluations() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT ARRAY(SELECT o.id FROM public.ats_interview_assignments m
    JOIN public.ats_evaluations mine ON mine.tenant_id = m.tenant_id AND mine.assignment_id = m.id
    JOIN public.ats_interview_assignments o ON o.tenant_id = m.tenant_id
      AND o.application_id = m.application_id AND o.round = m.round
    WHERE m.tenant_id = public.app_tenant_id() AND m.id = ANY ((SELECT public.app_ats_my_assignments())::uuid[]))
$$;
--> statement-breakpoint
-- 면접관에게 필요한 공고 정보만 준다. 공고 표와 이력은 열지 않는다.
CREATE FUNCTION app_ats_my_interviews()
RETURNS TABLE (assignment_id uuid, application_id uuid, title text, round_name text, items_version integer, items jsonb, form jsonb,
  assigned_at timestamptz, submitted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, m.application_id, p.title, n.rounds[m.round], n.items_version, n.items, r.content -> 'form', m.assigned_at, e.submitted_at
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
-- 모든 화면의 메뉴에 쓰는 건수. 공고와 양식은 읽지 않는다.
CREATE FUNCTION app_ats_my_interview_count() RETURNS TABLE (total integer, waiting integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*)::integer, (count(*) FILTER (WHERE e.assignment_id IS NULL))::integer
  FROM unnest(public.app_ats_my_assignments()) AS mine(id)
  LEFT JOIN public.ats_evaluations e ON e.tenant_id = public.app_tenant_id() AND e.assignment_id = mine.id
$$;
--> statement-breakpoint
-- 배정과 면접관 이름. 맡은 HR은 모두, 면접관은 읽을 수 있는 평가의 것만 본다.
-- available은 살아 있는 배정의 면접관이 지금 볼 수 있는지다(휴직·퇴사·계정 중지면 false).
CREATE FUNCTION app_ats_interviewers(p_application uuid)
RETURNS TABLE (assignment_id uuid, round integer, user_id uuid, name text, emp_no text, assigned_at timestamptz, ended_at timestamptz,
  available boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, m.round, m.user_id, e.name, e.emp_no, m.assigned_at, m.ended_at,
    m.ended_at IS NULL AND public.app_ats_can_interview(m.user_id)
  FROM public.ats_interview_assignments m
  JOIN public.users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
  LEFT JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id
  WHERE m.tenant_id = public.app_tenant_id() AND m.application_id = p_application
    AND (m.posting_id = ANY (public.app_ats_review_postings()) OR m.id = ANY (public.app_ats_peer_evaluations()))
  ORDER BY m.round, m.assigned_at, m.id
$$;
--> statement-breakpoint
-- 사번이나 이름이 정확히 같은 직원만 찾는다. 직원 명단을 훑는 데 쓸 수 없게 한다.
CREATE FUNCTION app_ats_find_interviewers(p_query text) RETURNS TABLE (user_id uuid, name text, emp_no text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT u.id, e.name, e.emp_no FROM public.users u
  JOIN public.employees e ON e.tenant_id = u.tenant_id AND e.id = u.employee_id
  WHERE u.tenant_id = public.app_tenant_id() AND cardinality(public.app_ats_review_postings()) > 0
    AND (e.emp_no = btrim(p_query) OR e.name = btrim(p_query)) AND public.app_ats_can_interview(u.id)
  ORDER BY e.emp_no LIMIT 10
$$;
--> statement-breakpoint
CREATE FUNCTION check_ats_interview_plan() RETURNS trigger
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
    IF EXISTS (SELECT 1 FROM public.ats_interview_assignments m
        WHERE m.tenant_id = OLD.tenant_id AND m.posting_id = OLD.posting_id
          AND NEW.rounds[m.round] IS DISTINCT FROM OLD.rounds[m.round]) THEN
      RAISE EXCEPTION '면접관을 배정한 면접의 이름과 순서는 바꿀 수 없습니다.'
        USING ERRCODE = '23514', CONSTRAINT = 'ats_interview_round_used';
    END IF;
    NEW.items_version := OLD.items_version + (NEW.items IS DISTINCT FROM OLD.items)::integer;
  END IF;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_interview_plans_check BEFORE INSERT OR UPDATE ON ats_interview_plans
  FOR EACH ROW EXECUTE FUNCTION check_ats_interview_plan();
--> statement-breakpoint
CREATE FUNCTION check_ats_interview_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
  v_rounds integer;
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
  SELECT cardinality(n.rounds) INTO v_rounds FROM public.ats_interview_plans n
    WHERE n.tenant_id = a.tenant_id AND n.posting_id = a.posting_id FOR SHARE;
  IF a.status <> 'received' OR a.stage <> 'interview' OR v_rounds IS NULL OR NEW.round > v_rounds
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
CREATE TRIGGER ats_interview_assignments_check BEFORE INSERT OR UPDATE ON ats_interview_assignments
  FOR EACH ROW EXECUTE FUNCTION check_ats_interview_assignment();
--> statement-breakpoint
-- 지원자가 면접 단계를 벗어나면 배정이 모두 끝난다(V5).
CREATE FUNCTION end_ats_interviews() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.ats_interview_assignments SET ended_at = now()
    WHERE tenant_id = NEW.tenant_id AND application_id = NEW.application_id AND ended_at IS NULL;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_application_events_end_interviews AFTER INSERT ON ats_application_events
  FOR EACH ROW WHEN (NEW.from_stage = 'interview') EXECUTE FUNCTION end_ats_interviews();
--> statement-breakpoint
CREATE FUNCTION check_ats_evaluation() RETURNS trigger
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
  -- 쓰는 사이 평가 항목이 바뀌었으면 받지 않는다. 내는 동안에도 바뀌지 않게 잡아 둔다.
  PERFORM 1 FROM public.ats_interview_plans n
    WHERE n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id AND n.items_version = NEW.items_version FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '평가 항목이 바뀌었습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_evaluation_items_changed';
  END IF;
  NEW.posting_id := m.posting_id;
  NEW.submitted_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_evaluations_check BEFORE INSERT ON ats_evaluations
  FOR EACH ROW EXECUTE FUNCTION check_ats_evaluation();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_ats_my_assignments(), app_ats_interview_applications(), app_ats_peer_evaluations(),
  app_ats_my_interviews(), app_ats_my_interview_count(), app_ats_interviewers(uuid), app_ats_can_interview(uuid), app_ats_find_interviewers(text),
  check_ats_interview_plan(), check_ats_interview_assignment(), end_ats_interviews(), check_ats_evaluation() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_my_assignments(), app_ats_interview_applications(), app_ats_peer_evaluations(),
  app_ats_my_interviews(), app_ats_my_interview_count(), app_ats_interviewers(uuid),
  app_ats_find_interviewers(text) TO app_user;
--> statement-breakpoint
-- 배정된 면접관도 지원서와 첨부를 읽는다. 단계 이력은 맡은 HR만 읽는다(V6).
DROP POLICY actor_required ON ats_applications;
--> statement-breakpoint
CREATE POLICY actor_required ON ats_applications AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_intake())
    OR (status = 'received' AND (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])
      OR id = ANY ((SELECT public.app_ats_interview_applications())::uuid[]))))
  WITH CHECK ((SELECT public.app_ats_intake()));
--> statement-breakpoint
DROP POLICY actor_required ON ats_application_events;
--> statement-breakpoint
CREATE POLICY actor_required ON ats_application_events AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_actor_ok()) AND EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.id = application_id AND a.posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])))
  WITH CHECK ((SELECT public.app_actor_ok()) AND EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.id = application_id AND a.posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])));
--> statement-breakpoint
REVOKE ALL ON ats_interview_plans FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_interview_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_interview_plans TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_interview_plans TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_interview_plans FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
REVOKE ALL ON ats_interview_assignments FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_interview_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_interview_assignments TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_interview_assignments TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_interview_assignments FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
REVOKE ALL ON ats_evaluations FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_evaluations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_evaluations TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_evaluations TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_evaluations FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY actor_required ON ats_interview_plans AS RESTRICTIVE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
CREATE POLICY actor_required ON ats_interview_assignments AS RESTRICTIVE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
CREATE POLICY actor_required ON ats_evaluations AS RESTRICTIVE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])
    OR assignment_id = ANY ((SELECT public.app_ats_peer_evaluations())::uuid[]))
  WITH CHECK (assignment_id = ANY ((SELECT public.app_ats_my_assignments())::uuid[]));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (rounds, items, version) ON ats_interview_plans TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (ended_at) ON ats_interview_assignments TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON ats_evaluations TO app_user;
