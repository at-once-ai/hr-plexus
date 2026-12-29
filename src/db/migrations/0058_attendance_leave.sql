-- 2-1c 근태·휴가 MVP 휴가·연차·Core HR 이벤트 연동(PRD 5.3, v1.30.91 A1·A5·A8):
-- 휴가 유형, 근로기준법 제60조 연차 자동 부여·소멸 원장(정수 0.1일 단위 tenths), 휴가 신청·승인(자가 승인 DB 차단).
-- 모든 RLS 정책은 TO app_user로 한정하고 operator_archive_check_owner 최소 정책을 동시 부여한다.
CREATE TYPE attendance_leave_unit AS ENUM ('day', 'half_am', 'half_pm');
--> statement-breakpoint
CREATE TYPE attendance_leave_request_status AS ENUM ('pending', 'approved', 'rejected', 'cancelled');
--> statement-breakpoint
CREATE TABLE attendance_leave_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  code text NOT NULL CHECK (char_length(btrim(code)) BETWEEN 1 AND 40),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  is_annual boolean NOT NULL DEFAULT false,
  paid boolean NOT NULL DEFAULT true,
  allow_half_day boolean NOT NULL DEFAULT true,
  max_days_per_request smallint CHECK (max_days_per_request IS NULL OR max_days_per_request BETWEEN 1 AND 365),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
--> statement-breakpoint
CREATE TABLE attendance_leave_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  grant_key text NOT NULL CHECK (char_length(btrim(grant_key)) BETWEEN 1 AND 80),
  grant_kind text NOT NULL CHECK (grant_kind IN ('monthly_accrual', 'annual_grant', 'manual_adjust')),
  granted_tenths integer NOT NULL CHECK (granted_tenths BETWEEN -3650 AND 3650 AND granted_tenths <> 0),
  effective_from date NOT NULL,
  expires_on date NOT NULL CHECK (expires_on >= effective_from),
  basis text NOT NULL CHECK (basis IN ('hire_date', 'fiscal_year', 'manual')),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, employee_id, grant_key),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX attendance_leave_grants_emp ON attendance_leave_grants(tenant_id, employee_id, expires_on DESC);
--> statement-breakpoint
CREATE TABLE attendance_leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  unit attendance_leave_unit NOT NULL DEFAULT 'day',
  days_tenths integer NOT NULL CHECK (days_tenths BETWEEN 5 AND 3650),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 300),
  status attendance_leave_request_status NOT NULL DEFAULT 'pending',
  requested_by uuid NOT NULL,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR char_length(decision_note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, leave_type_id) REFERENCES attendance_leave_types(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users(tenant_id, id),
  CHECK ((unit = 'day' AND days_tenths % 10 = 0) OR (unit IN ('half_am', 'half_pm') AND start_date = end_date AND days_tenths = 5)),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK (
    (status IN ('pending', 'cancelled') AND decided_by IS NULL AND decided_at IS NULL)
    OR (status IN ('approved', 'rejected') AND decided_by IS NOT NULL AND decided_at IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX attendance_leave_requests_emp_dates ON attendance_leave_requests(tenant_id, employee_id, start_date DESC);
--> statement-breakpoint
CREATE INDEX attendance_leave_requests_status ON attendance_leave_requests(tenant_id, status, created_at DESC);
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'attendance_leave_types',
    'attendance_leave_grants',
    'attendance_leave_requests'
  ] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, app_user', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO app_user USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id())', t);
    EXECUTE format('CREATE POLICY actor_required ON %I AS RESTRICTIVE TO app_user USING ((SELECT public.app_attendance_actor())) WITH CHECK ((SELECT public.app_attendance_actor()))', t);
    EXECUTE format('GRANT SELECT (tenant_id) ON %I TO operator_archive_check_owner', t);
    EXECUTE format('CREATE POLICY operator_archive_check_select ON %I FOR SELECT TO operator_archive_check_owner USING (true)', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE POLICY read_meta ON attendance_leave_types AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT public.app_attendance_can_read_meta()));
--> statement-breakpoint
CREATE POLICY write_hr_all ON attendance_leave_types AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY update_hr_all ON attendance_leave_types AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_is_system() OR public.app_has_role('hr', true))
  WITH CHECK (public.app_is_system() OR public.app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY user_scope ON attendance_leave_grants AS RESTRICTIVE FOR SELECT TO app_user
  USING (public.app_is_system() OR employee_id = ANY(public.app_visible_employees()));
--> statement-breakpoint
CREATE POLICY write_hr ON attendance_leave_grants AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_attendance_hr(employee_id));
--> statement-breakpoint
CREATE POLICY update_hr ON attendance_leave_grants AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_attendance_hr(employee_id))
  WITH CHECK (public.app_attendance_hr(employee_id));
--> statement-breakpoint
CREATE POLICY user_scope ON attendance_leave_requests AS RESTRICTIVE FOR SELECT TO app_user
  USING (public.app_is_system() OR employee_id = ANY(public.app_visible_employees()));
--> statement-breakpoint
CREATE POLICY insert_self ON attendance_leave_requests AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (
    public.app_is_system()
    OR (
      employee_id = public.app_attendance_self_employee()
      AND requested_by = public.app_user_id()
      AND public.app_attendance_employed(employee_id, start_date)
      AND status = 'pending'
    )
  );
--> statement-breakpoint
CREATE POLICY update_actor ON attendance_leave_requests AS RESTRICTIVE FOR UPDATE TO app_user
  USING (
    public.app_is_system()
    OR (
      status = 'pending'
      AND (
        (requested_by = public.app_user_id() AND employee_id = public.app_attendance_self_employee())
        OR public.app_attendance_can_approve(employee_id, requested_by)
      )
    )
    OR (
      status = 'approved'
      AND (
        public.app_attendance_hr(employee_id)
        OR (
          requested_by = public.app_user_id()
          AND employee_id = public.app_attendance_self_employee()
          AND start_date > public.app_today()
        )
      )
    )
  )
  WITH CHECK (
    public.app_is_system()
    OR (
      status = 'cancelled'
      AND (
        (requested_by = public.app_user_id() AND employee_id = public.app_attendance_self_employee())
        OR public.app_attendance_hr(employee_id)
      )
    )
    OR (
      status IN ('approved', 'rejected')
      AND decided_by = public.app_user_id()
      AND public.app_attendance_can_approve(employee_id, requested_by)
    )
  );
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
  attendance_leave_types,
  attendance_leave_grants,
  attendance_leave_requests
TO app_user;
--> statement-breakpoint
CREATE FUNCTION guard_attendance_leave_request_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.employee_id <> OLD.employee_id
     OR NEW.leave_type_id <> OLD.leave_type_id
     OR NEW.start_date <> OLD.start_date
     OR NEW.end_date <> OLD.end_date
     OR NEW.unit <> OLD.unit
     OR NEW.days_tenths <> OLD.days_tenths
     OR NEW.reason <> OLD.reason
     OR NEW.requested_by <> OLD.requested_by THEN
    RAISE EXCEPTION '휴가 신청 핵심 항목은 수정할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status IN ('rejected', 'cancelled') THEN
    RAISE EXCEPTION '이미 종료된 휴가 신청은 변경할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'approved' AND NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION '승인된 휴가 신청은 취소만 가능합니다.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_leave_requests_guard_update
  BEFORE UPDATE ON attendance_leave_requests
  FOR EACH ROW EXECUTE FUNCTION guard_attendance_leave_request_update();
