-- 2-2a 직무·역량 체계(PRD 5.1, v1.30.92 J1~J6):
-- 역량 사전(공통/리더십/직무), Core HR 직무 코드(codes.kind='job') 1:1 연계 직무기술서(JD), 직무별 필요 역량(숙련 수준 1~5).
-- Amazon RDS 비슈퍼유저 호환: REVOKE FROM PUBLIC/app_user, TO app_user RLS, operator_archive_check_owner 최소 정책, FORCE RLS 미사용.
CREATE TYPE hris_competency_category AS ENUM ('core', 'leadership', 'job');
--> statement-breakpoint
CREATE TYPE hris_job_profile_status AS ENUM ('draft', 'published', 'archived');
--> statement-breakpoint
CREATE FUNCTION app_hris_jobs_actor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system() OR (
    public.app_actor_ok()
    AND public.app_module_subscribed('hris', public.app_today())
    AND EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = public.app_user_id()
        AND u.tenant_id = public.app_tenant_id()
        AND u.disabled_at IS NULL
        AND NOT u.must_change_password
        AND (
          u.employee_id IS NULL
          OR EXISTS (
            SELECT 1 FROM public.app_emp_state(public.app_tenant_id(), public.app_today(), u.employee_id) s
            WHERE s.dimension = 'status' AND s.text_value IN ('active', 'leave')
          )
        )
    )
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_hris_jobs_can_read() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system()
    OR public.app_has_role('hr')
    OR public.app_has_role('executive')
    OR EXISTS (
      SELECT 1
      FROM public.users u
      JOIN public.employees e ON e.id = u.employee_id AND e.tenant_id = u.tenant_id
      WHERE u.id = public.app_user_id()
        AND u.tenant_id = public.app_tenant_id()
        AND u.disabled_at IS NULL
        AND NOT u.must_change_password
        AND e.registered
    )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_hris_jobs_actor(), app_hris_jobs_can_read() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_hris_jobs_actor(), app_hris_jobs_can_read() TO app_user;
--> statement-breakpoint
CREATE TABLE hris_competencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  code text NOT NULL CHECK (char_length(btrim(code)) BETWEEN 1 AND 40),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  category hris_competency_category NOT NULL,
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 1000),
  level_guide jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(level_guide) = 'object'),
  active boolean NOT NULL DEFAULT true,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE TABLE hris_job_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  job_code_id uuid NOT NULL,
  job_family text NOT NULL CHECK (char_length(btrim(job_family)) BETWEEN 1 AND 80),
  summary text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 1 AND 500),
  responsibilities text[] NOT NULL DEFAULT ARRAY[]::text[] CHECK (coalesce(array_length(responsibilities, 1), 0) <= 30),
  requirements text[] NOT NULL DEFAULT ARRAY[]::text[] CHECK (coalesce(array_length(requirements, 1), 0) <= 30),
  preferred text[] NOT NULL DEFAULT ARRAY[]::text[] CHECK (coalesce(array_length(preferred, 1), 0) <= 30),
  status hris_job_profile_status NOT NULL DEFAULT 'draft',
  published_at timestamptz,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, job_code_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, job_code_id) REFERENCES codes(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id),
  CHECK ((status <> 'published') OR published_at IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE hris_job_profile_competencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  job_profile_id uuid NOT NULL,
  competency_id uuid NOT NULL,
  required_level smallint NOT NULL CHECK (required_level BETWEEN 1 AND 5),
  required boolean NOT NULL DEFAULT true,
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, job_profile_id, competency_id),
  FOREIGN KEY (tenant_id, job_profile_id) REFERENCES hris_job_profiles(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, competency_id) REFERENCES hris_competencies(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX hris_job_profiles_status ON hris_job_profiles(tenant_id, status, job_family);
--> statement-breakpoint
CREATE INDEX hris_job_profile_comp_profile ON hris_job_profile_competencies(tenant_id, job_profile_id);
--> statement-breakpoint
CREATE FUNCTION check_hris_job_profile_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.codes c
    WHERE c.id = NEW.job_code_id
      AND c.tenant_id = NEW.tenant_id
      AND c.kind = 'job'
  ) THEN
    RAISE EXCEPTION '직무기술서는 Core HR 직무 코드(kind=job)만 참조할 수 있습니다.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER hris_job_profiles_check_code
  BEFORE INSERT OR UPDATE OF job_code_id ON hris_job_profiles
  FOR EACH ROW EXECUTE FUNCTION check_hris_job_profile_code();
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'hris_competencies',
    'hris_job_profiles',
    'hris_job_profile_competencies'
  ] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, app_user', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO app_user USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id())', t);
    EXECUTE format('CREATE POLICY actor_required ON %I AS RESTRICTIVE TO app_user USING ((SELECT public.app_hris_jobs_actor())) WITH CHECK ((SELECT public.app_hris_jobs_actor()))', t);
    EXECUTE format('GRANT SELECT (tenant_id) ON %I TO operator_archive_check_owner', t);
    EXECUTE format('CREATE POLICY operator_archive_check_select ON %I FOR SELECT TO operator_archive_check_owner USING (true)', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE POLICY read_competencies ON hris_competencies AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT public.app_hris_jobs_can_read()));
--> statement-breakpoint
CREATE POLICY write_hr_all ON hris_competencies AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY update_hr_all ON hris_competencies AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_is_system() OR public.app_has_role('hr', true))
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY read_profiles ON hris_job_profiles AS RESTRICTIVE FOR SELECT TO app_user
  USING (
    public.app_is_system()
    OR public.app_has_role('hr', true)
    OR ((SELECT public.app_hris_jobs_can_read()) AND status = 'published')
  );
--> statement-breakpoint
CREATE POLICY write_hr_all ON hris_job_profiles AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY update_hr_all ON hris_job_profiles AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_is_system() OR public.app_has_role('hr', true))
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY read_profile_comp ON hris_job_profile_competencies AS RESTRICTIVE FOR SELECT TO app_user
  USING (
    public.app_is_system()
    OR public.app_has_role('hr', true)
    OR (
      (SELECT public.app_hris_jobs_can_read())
      AND EXISTS (
        SELECT 1 FROM public.hris_job_profiles p
        WHERE p.id = job_profile_id
          AND p.tenant_id = hris_job_profile_competencies.tenant_id
          AND p.status = 'published'
      )
    )
  );
--> statement-breakpoint
CREATE POLICY write_hr_all ON hris_job_profile_competencies AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY update_hr_all ON hris_job_profile_competencies AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_is_system() OR public.app_has_role('hr', true))
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY delete_hr_all ON hris_job_profile_competencies AS RESTRICTIVE FOR DELETE TO app_user
  USING (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON hris_competencies, hris_job_profiles TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON hris_job_profile_competencies TO app_user;
