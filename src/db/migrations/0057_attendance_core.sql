-- 2-1a 근태·휴가 MVP 기반(PRD 5.3, v1.30.91 A1~A9):
-- 근무 유형 4종(fixed/staggered/flexible/shift), 사원 시점 배정, 일별 출퇴근 기록(IP·위치 판정만 저장, GPS/IP 원문 미저장),
-- 출퇴근 정정 요청·승인(자가 승인 DB 차단). 모든 RLS 정책은 TO app_user로 한정하고 operator_archive_check_owner 정책을 동시 부여한다.
CREATE TYPE attendance_work_type_kind AS ENUM ('fixed', 'staggered', 'flexible', 'shift');
--> statement-breakpoint
CREATE TYPE attendance_record_source AS ENUM ('web', 'mobile', 'hr_manual', 'correction');
--> statement-breakpoint
CREATE TYPE attendance_correction_status AS ENUM ('pending', 'approved', 'rejected', 'cancelled');
--> statement-breakpoint
CREATE FUNCTION app_attendance_actor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system() OR (
    public.app_actor_ok()
    AND public.app_module_subscribed('attendance', public.app_today())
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
CREATE FUNCTION app_attendance_self_employee() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT u.employee_id
  FROM public.users u
  JOIN public.employees e ON e.id = u.employee_id AND e.tenant_id = u.tenant_id
  WHERE u.id = public.app_user_id()
    AND u.tenant_id = public.app_tenant_id()
    AND u.disabled_at IS NULL
    AND NOT u.must_change_password
    AND e.registered
$$;
--> statement-breakpoint
CREATE FUNCTION app_attendance_employed(p_employee uuid, p_date date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.employees e
    JOIN public.app_emp_state(public.app_tenant_id(), p_date, p_employee) s
      ON s.dimension = 'status' AND s.text_value = 'active'
    WHERE e.id = p_employee
      AND e.tenant_id = public.app_tenant_id()
      AND e.registered
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_attendance_hr(p_employee uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system() OR (
    public.app_has_role('hr')
    AND EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = p_employee AND e.tenant_id = public.app_tenant_id() AND e.registered
        AND (
          public.app_has_role('hr', true)
          OR EXISTS (
            SELECT 1 FROM public.app_emp_state(public.app_tenant_id(), public.app_today(), p_employee) s
            WHERE s.dimension = 'primary_org'
              AND s.org_id = ANY(public.app_subtree(
                public.app_tenant_id(),
                ARRAY(
                  SELECT unnest(r.org_ids) FROM public.user_roles r
                  WHERE r.tenant_id = public.app_tenant_id()
                    AND r.user_id = public.app_user_id()
                    AND r.role = 'hr'
                    AND r.scope = 'orgs'
                ),
                public.app_today()
              ))
          )
        )
    )
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_attendance_leader(p_employee uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.employees target ON target.id = p_employee AND target.tenant_id = u.tenant_id AND target.registered
    WHERE u.id = public.app_user_id()
      AND u.tenant_id = public.app_tenant_id()
      AND u.disabled_at IS NULL
      AND NOT u.must_change_password
      AND u.employee_id IS NOT NULL
      AND u.employee_id <> p_employee
      AND EXISTS (
        SELECT 1
        FROM public.app_emp_state(u.tenant_id, public.app_today(), p_employee) s
        WHERE s.dimension = 'primary_org'
          AND s.org_id = ANY(public.app_subtree(
            u.tenant_id,
            public.app_leader_orgs(u.tenant_id, u.employee_id, public.app_today()),
            public.app_today()
          ))
      )
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_attendance_can_read_meta() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system()
    OR public.app_has_role('hr')
    OR public.app_has_role('executive')
    OR public.app_attendance_self_employee() IS NOT NULL
$$;
--> statement-breakpoint
CREATE FUNCTION app_attendance_can_approve(p_employee uuid, p_requested_by uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system()
    OR (
      public.app_user_id() IS NOT NULL
      AND public.app_user_id() <> p_requested_by
      AND (public.app_attendance_hr(p_employee) OR public.app_attendance_leader(p_employee))
    )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_attendance_actor(),
  app_attendance_self_employee(),
  app_attendance_employed(uuid, date),
  app_attendance_hr(uuid),
  app_attendance_leader(uuid),
  app_attendance_can_read_meta(),
  app_attendance_can_approve(uuid, uuid)
FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_attendance_actor(),
  app_attendance_self_employee(),
  app_attendance_employed(uuid, date),
  app_attendance_hr(uuid),
  app_attendance_leader(uuid),
  app_attendance_can_read_meta(),
  app_attendance_can_approve(uuid, uuid)
TO app_user;
--> statement-breakpoint
CREATE TABLE attendance_settings (
  tenant_id uuid PRIMARY KEY DEFAULT app_tenant_id() REFERENCES tenants(id),
  week_start_day smallint NOT NULL DEFAULT 1 CHECK (week_start_day BETWEEN 0 AND 6),
  ip_restriction_enabled boolean NOT NULL DEFAULT false,
  allowed_cidrs text[] NOT NULL DEFAULT ARRAY[]::text[] CHECK (coalesce(array_length(allowed_cidrs, 1), 0) <= 30),
  location_restriction_enabled boolean NOT NULL DEFAULT false,
  allowed_locations jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(allowed_locations) = 'array' AND jsonb_array_length(allowed_locations) <= 20),
  annual_leave_basis text NOT NULL DEFAULT 'hire_date' CHECK (annual_leave_basis IN ('hire_date', 'fiscal_year')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE TABLE attendance_work_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  code text NOT NULL CHECK (char_length(btrim(code)) BETWEEN 1 AND 40),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  kind attendance_work_type_kind NOT NULL,
  work_days smallint[] NOT NULL DEFAULT ARRAY[1,2,3,4,5]::smallint[]
    CHECK (coalesce(array_length(work_days, 1), 0) BETWEEN 1 AND 7 AND work_days <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
  start_minute smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute smallint NOT NULL CHECK (end_minute BETWEEN 1 AND 2879 AND end_minute > start_minute AND end_minute - start_minute <= 1440),
  flex_start_min smallint CHECK (flex_start_min IS NULL OR flex_start_min BETWEEN 0 AND 1439),
  flex_start_max smallint CHECK (flex_start_max IS NULL OR flex_start_max BETWEEN 0 AND 1439),
  core_start_minute smallint CHECK (core_start_minute IS NULL OR core_start_minute BETWEEN 0 AND 1439),
  core_end_minute smallint CHECK (core_end_minute IS NULL OR core_end_minute BETWEEN 1 AND 1440),
  settlement_weeks smallint CHECK (settlement_weeks IS NULL OR settlement_weeks BETWEEN 1 AND 4),
  auto_break_statutory boolean NOT NULL DEFAULT true,
  fixed_break_minutes smallint NOT NULL DEFAULT 0 CHECK (fixed_break_minutes BETWEEN 0 AND 480),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  CHECK ((flex_start_min IS NULL) = (flex_start_max IS NULL) AND (flex_start_min IS NULL OR flex_start_max >= flex_start_min)),
  CHECK ((core_start_minute IS NULL) = (core_end_minute IS NULL) AND (core_start_minute IS NULL OR core_end_minute > core_start_minute))
);
--> statement-breakpoint
CREATE TABLE attendance_work_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  work_type_id uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to date CHECK (effective_to IS NULL OR effective_to >= effective_from),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, employee_id, effective_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, work_type_id) REFERENCES attendance_work_types(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX attendance_work_assignments_emp ON attendance_work_assignments(tenant_id, employee_id, effective_from DESC);
--> statement-breakpoint
CREATE TABLE attendance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  work_date date NOT NULL,
  work_type_id uuid,
  clock_in_at timestamptz,
  clock_out_at timestamptz,
  manual_break_minutes integer NOT NULL DEFAULT 0 CHECK (manual_break_minutes BETWEEN 0 AND 480),
  applied_break_minutes integer NOT NULL DEFAULT 0 CHECK (applied_break_minutes BETWEEN 0 AND 480),
  worked_minutes integer NOT NULL DEFAULT 0 CHECK (worked_minutes BETWEEN 0 AND 1440),
  regular_minutes integer NOT NULL DEFAULT 0 CHECK (regular_minutes BETWEEN 0 AND 1440),
  overtime_minutes integer NOT NULL DEFAULT 0 CHECK (overtime_minutes BETWEEN 0 AND 1440),
  night_minutes integer NOT NULL DEFAULT 0 CHECK (night_minutes BETWEEN 0 AND 1440),
  holiday_minutes integer NOT NULL DEFAULT 0 CHECK (holiday_minutes BETWEEN 0 AND 1440),
  clock_in_source attendance_record_source NOT NULL DEFAULT 'web',
  clock_out_source attendance_record_source,
  ip_verified boolean,
  location_verified boolean,
  location_label text CHECK (location_label IS NULL OR char_length(location_label) <= 80),
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, employee_id, work_date),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, work_type_id) REFERENCES attendance_work_types(tenant_id, id),
  CHECK (clock_out_at IS NULL OR (clock_in_at IS NOT NULL AND clock_out_at > clock_in_at AND clock_out_at <= clock_in_at + interval '24 hours')),
  CHECK (regular_minutes + overtime_minutes + holiday_minutes = worked_minutes),
  CHECK (night_minutes <= worked_minutes)
);
--> statement-breakpoint
CREATE INDEX attendance_records_date ON attendance_records(tenant_id, work_date DESC, employee_id);
--> statement-breakpoint
CREATE TABLE attendance_correction_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  work_date date NOT NULL,
  record_id uuid,
  status attendance_correction_status NOT NULL DEFAULT 'pending',
  requested_clock_in_at timestamptz NOT NULL,
  requested_clock_out_at timestamptz,
  requested_break_minutes integer NOT NULL DEFAULT 0 CHECK (requested_break_minutes BETWEEN 0 AND 480),
  previous_clock_in_at timestamptz,
  previous_clock_out_at timestamptz,
  previous_break_minutes integer CHECK (previous_break_minutes IS NULL OR previous_break_minutes BETWEEN 0 AND 480),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 2 AND 300),
  requested_by uuid NOT NULL,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR char_length(decision_note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, record_id) REFERENCES attendance_records(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users(tenant_id, id),
  CHECK (requested_clock_out_at IS NULL OR (requested_clock_out_at > requested_clock_in_at AND requested_clock_out_at <= requested_clock_in_at + interval '24 hours')),
  CHECK (status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND decided_by <> requested_by)),
  CHECK (status <> 'rejected' OR (decision_note IS NOT NULL AND char_length(btrim(decision_note)) >= 1)),
  CHECK (status <> 'pending' OR (decided_by IS NULL AND decided_at IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX attendance_correction_one_pending
  ON attendance_correction_requests(tenant_id, employee_id, work_date)
  WHERE status = 'pending';
--> statement-breakpoint
CREATE INDEX attendance_correction_tenant_status
  ON attendance_correction_requests(tenant_id, status, created_at DESC);
--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY[
    'attendance_settings',
    'attendance_work_types',
    'attendance_work_assignments',
    'attendance_records',
    'attendance_correction_requests'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, app_user', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO app_user USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id())', t);
    EXECUTE format('CREATE POLICY actor_required ON %I AS RESTRICTIVE TO app_user USING ((SELECT public.app_attendance_actor())) WITH CHECK ((SELECT public.app_attendance_actor()))', t);
    EXECUTE format('GRANT SELECT (tenant_id) ON %I TO operator_archive_check_owner', t);
    EXECUTE format('CREATE POLICY operator_archive_check_select ON %I FOR SELECT TO operator_archive_check_owner USING (true)', t);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON attendance_settings, attendance_work_types, attendance_work_assignments, attendance_records, attendance_correction_requests TO app_user;
--> statement-breakpoint
CREATE POLICY read_meta ON attendance_settings AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT public.app_attendance_can_read_meta()));
--> statement-breakpoint
CREATE POLICY write_hr_all ON attendance_settings AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY update_hr_all ON attendance_settings AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_is_system() OR public.app_has_role('hr', true))
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY read_meta ON attendance_work_types AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT public.app_attendance_can_read_meta()));
--> statement-breakpoint
CREATE POLICY write_hr_all ON attendance_work_types AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY update_hr_all ON attendance_work_types AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_is_system() OR public.app_has_role('hr', true))
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY user_scope ON attendance_work_assignments AS RESTRICTIVE FOR SELECT TO app_user
  USING (public.app_is_system() OR employee_id = ANY(public.app_visible_employees()));
--> statement-breakpoint
CREATE POLICY write_hr ON attendance_work_assignments AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_attendance_hr(employee_id));
--> statement-breakpoint
CREATE POLICY update_hr ON attendance_work_assignments AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_attendance_hr(employee_id))
  WITH CHECK (public.app_attendance_hr(employee_id));
--> statement-breakpoint
CREATE POLICY user_scope ON attendance_records AS RESTRICTIVE FOR SELECT TO app_user
  USING (public.app_is_system() OR employee_id = ANY(public.app_visible_employees()));
--> statement-breakpoint
CREATE POLICY write_record_insert ON attendance_records AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (
    public.app_is_system()
    OR public.app_attendance_hr(employee_id)
    OR public.app_attendance_leader(employee_id)
    OR (
      employee_id = public.app_attendance_self_employee()
      AND public.app_attendance_employed(employee_id, work_date)
      AND clock_out_at IS NULL
      AND clock_in_source IN ('web', 'mobile')
    )
  );
--> statement-breakpoint
CREATE POLICY write_record_update ON attendance_records AS RESTRICTIVE FOR UPDATE TO app_user
  USING (
    public.app_is_system()
    OR public.app_attendance_hr(employee_id)
    OR public.app_attendance_leader(employee_id)
    OR (
      employee_id = public.app_attendance_self_employee()
      AND public.app_attendance_employed(employee_id, work_date)
      AND clock_out_at IS NULL
    )
  )
  WITH CHECK (
    public.app_is_system()
    OR public.app_attendance_hr(employee_id)
    OR public.app_attendance_leader(employee_id)
    OR (
      employee_id = public.app_attendance_self_employee()
      AND public.app_attendance_employed(employee_id, work_date)
      AND clock_in_source IN ('web', 'mobile')
      AND (clock_out_source IS NULL OR clock_out_source IN ('web', 'mobile'))
    )
  );
--> statement-breakpoint
CREATE POLICY user_scope ON attendance_correction_requests AS RESTRICTIVE FOR SELECT TO app_user
  USING (public.app_is_system() OR employee_id = ANY(public.app_visible_employees()));
--> statement-breakpoint
CREATE POLICY insert_self ON attendance_correction_requests AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (
    public.app_is_system()
    OR (
      requested_by = public.app_user_id()
      AND employee_id = public.app_attendance_self_employee()
      AND status = 'pending'
    )
  );
--> statement-breakpoint
CREATE POLICY update_actor ON attendance_correction_requests AS RESTRICTIVE FOR UPDATE TO app_user
  USING (
    public.app_is_system()
    OR (requested_by = public.app_user_id() AND status = 'pending')
    OR (status = 'pending' AND public.app_attendance_can_approve(employee_id, requested_by))
  )
  WITH CHECK (
    public.app_is_system()
    OR (requested_by = public.app_user_id() AND status = 'cancelled')
    OR (
      status IN ('approved', 'rejected')
      AND decided_by = public.app_user_id()
      AND public.app_attendance_can_approve(employee_id, requested_by)
    )
  );
