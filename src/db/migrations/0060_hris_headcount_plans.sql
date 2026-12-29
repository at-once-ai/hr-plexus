-- 2-2b 정원(TO) 관리(PRD 5.1, v1.30.93 H1~H7).
-- 조직(필수)·직무(선택)·기간별 계획 인원과, 이름 없이 인원수만 돌려주는 집계 함수.
-- Amazon RDS 비슈퍼유저 호환: REVOKE FROM PUBLIC/app_user, TO app_user RLS, operator_archive_check_owner 최소 정책, FORCE RLS 미사용.
CREATE TABLE hris_headcount_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  org_id uuid NOT NULL,
  job_code_id uuid,
  start_date date NOT NULL CHECK (start_date BETWEEN '1970-01-01' AND '2100-12-31'),
  end_date date NOT NULL CHECK (end_date BETWEEN '1970-01-01' AND '2100-12-31'),
  planned_count integer NOT NULL CHECK (planned_count BETWEEN 0 AND 100000),
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 200),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  cancelled_at timestamptz,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (start_date <= end_date),
  FOREIGN KEY (tenant_id, org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, job_code_id) REFERENCES codes(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX hris_headcount_plans_org ON hris_headcount_plans(tenant_id, org_id, start_date) WHERE cancelled_at IS NULL;
--> statement-breakpoint
-- 정원을 등록·수정할 수 있는 조직. NULL이면 전사. 리더로서 보는 조직은 포함하지 않는다. 항상 오늘 조직도 기준.
CREATE FUNCTION app_hris_headcount_write_orgs() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN public.app_is_system() OR public.app_has_role('hr', true) THEN NULL
    ELSE public.app_subtree(
      public.app_tenant_id(),
      ARRAY(
        SELECT unnest(r.org_ids) FROM public.user_roles r
        WHERE r.tenant_id = public.app_tenant_id() AND r.user_id = public.app_user_id()
          AND r.role = 'hr' AND r.scope = 'orgs'
      ),
      public.app_today()
    ) END
$$;
--> statement-breakpoint
-- 날짜별 조직·직무 인원수(H5·H6). 재직·휴직자를 주 소속에서 한 번만 센다. 확정된 이력만 있는 app_emp_state를 쓴다.
-- 범위 밖에서 옮겨 올 사람도 인원수에는 반영하되 누구인지는 돌려주지 않는다.
CREATE FUNCTION app_hris_headcount_counts(p_dates date[])
RETURNS TABLE (as_of date, org_id uuid, job_code_id uuid, employed integer, on_leave integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := public.app_tenant_id();
  v_system boolean := public.app_is_system();
  v_orgs uuid[];
BEGIN
  IF v_tenant IS NULL OR NOT public.app_hris_jobs_actor() THEN RETURN; END IF;
  IF cardinality(p_dates) > 100 THEN
    RAISE EXCEPTION '한 번에 100개 날짜까지만 계산할 수 있습니다.' USING ERRCODE = '22023';
  END IF;
  IF NOT v_system THEN v_orgs := public.app_scope_orgs(); END IF;
  RETURN QUERY
  SELECT d.day, x.org, x.job, count(*)::integer,
    (count(*) FILTER (WHERE x.status = 'leave'))::integer
  FROM (SELECT DISTINCT unnest(p_dates) AS day) d
  CROSS JOIN LATERAL (
    SELECT s.employee_id,
      (array_agg(s.org_id) FILTER (WHERE s.dimension = 'primary_org'))[1] AS org,
      (array_agg(s.code_id) FILTER (WHERE s.dimension = 'job'))[1] AS job,
      (array_agg(s.text_value) FILTER (WHERE s.dimension = 'status'))[1] AS status
    FROM public.app_emp_state(v_tenant, d.day) s
    GROUP BY s.employee_id
  ) x
  WHERE x.status IN ('active', 'leave') AND x.org IS NOT NULL
    AND (v_orgs IS NULL OR x.org = ANY (v_orgs))
  GROUP BY d.day, x.org, x.job;
END
$$;
--> statement-breakpoint
-- 직무 코드 종류와 기간 겹침(H1·H3) 검사. 같은 조직의 쓰기는 잠금으로 차례대로 처리한다.
CREATE FUNCTION check_hris_headcount_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_orgs uuid[] := public.app_hris_headcount_write_orgs();
BEGIN
  -- 이 검사는 RLS보다 먼저 실행된다. 권한 밖 조직에 계획이 있는지 오류로 알 수 없게 권한부터 본다.
  -- 표 소유자도 회사 문맥(app.tenant_id, 시스템)을 지정해야 쓸 수 있다. 나중에 값을 채우는 마이그레이션은 이 점을 따른다.
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id()
    OR public.app_hris_jobs_actor() IS NOT TRUE
    OR (v_orgs IS NULL OR NEW.org_id = ANY (v_orgs)) IS NOT TRUE THEN
    RAISE EXCEPTION '이 조직의 정원을 바꿀 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION '취소한 정원 계획은 바꿀 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  IF NEW.cancelled_at IS NOT NULL THEN RETURN NEW; END IF;
  IF NEW.job_code_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.codes c
    WHERE c.id = NEW.job_code_id AND c.tenant_id = NEW.tenant_id AND c.kind = 'job'
  ) THEN
    RAISE EXCEPTION '정원 계획은 Core HR 직무 코드(kind=job)만 참조할 수 있습니다.' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('hris_headcount:' || NEW.tenant_id::text || ':' || NEW.org_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.hris_headcount_plans p
    WHERE p.tenant_id = NEW.tenant_id AND p.org_id = NEW.org_id AND p.id <> NEW.id
      AND p.cancelled_at IS NULL
      AND p.start_date <= NEW.end_date AND p.end_date >= NEW.start_date
      AND (p.job_code_id IS NULL OR NEW.job_code_id IS NULL OR p.job_code_id = NEW.job_code_id)
  ) THEN
    RAISE EXCEPTION '기간이 겹치는 정원 계획이 있습니다.' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER hris_headcount_plans_check
  BEFORE INSERT OR UPDATE ON hris_headcount_plans
  FOR EACH ROW EXECUTE FUNCTION check_hris_headcount_plan();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_hris_headcount_write_orgs(), app_hris_headcount_counts(date[]), check_hris_headcount_plan() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_hris_headcount_write_orgs(), app_hris_headcount_counts(date[]) TO app_user;
--> statement-breakpoint
REVOKE ALL ON hris_headcount_plans FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE hris_headcount_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON hris_headcount_plans TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON hris_headcount_plans AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_hris_jobs_actor())) WITH CHECK ((SELECT public.app_hris_jobs_actor()));
--> statement-breakpoint
CREATE POLICY read_scope ON hris_headcount_plans AS RESTRICTIVE FOR SELECT TO app_user
  USING (
    (SELECT public.app_is_system())
    OR (SELECT public.app_scope_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_scope_orgs())::uuid[])
  );
--> statement-breakpoint
CREATE POLICY write_scope ON hris_headcount_plans AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (
    (SELECT public.app_hris_headcount_write_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_hris_headcount_write_orgs())::uuid[])
  );
--> statement-breakpoint
CREATE POLICY update_scope ON hris_headcount_plans AS RESTRICTIVE FOR UPDATE TO app_user
  USING (
    (SELECT public.app_hris_headcount_write_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_hris_headcount_write_orgs())::uuid[])
  )
  WITH CHECK (
    (SELECT public.app_hris_headcount_write_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_hris_headcount_write_orgs())::uuid[])
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON hris_headcount_plans TO app_user;
--> statement-breakpoint
-- 조직·직무·작성자는 등록 뒤 바꿀 수 없고, 삭제 권한은 주지 않는다(취소로 남긴다).
GRANT UPDATE (start_date, end_date, planned_count, note, version, cancelled_at, updated_by, updated_at) ON hris_headcount_plans TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON hris_headcount_plans TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON hris_headcount_plans FOR SELECT TO operator_archive_check_owner USING (true);
