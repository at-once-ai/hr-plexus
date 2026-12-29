-- 2-1e 근무 형태별 출퇴근 체크(PRD 5.3, v1.30.96 L1~L8):
-- 체크 장소 규칙(출근 전용/원격/혼합)과 사원별 배정, 장소 확인 결과·사유 승인, 위치 동의와 이용 기록.
-- 좌표는 어느 표에도 저장하지 않는다. 모든 정책은 TO app_user로 한정한다.
ALTER TABLE attendance_settings
  ADD COLUMN default_place_rule text NOT NULL DEFAULT 'remote'
  CHECK (default_place_rule IN ('office', 'remote', 'hybrid'));
--> statement-breakpoint
UPDATE attendance_settings SET default_place_rule = 'office'
  WHERE ip_restriction_enabled OR location_restriction_enabled;
--> statement-breakpoint
ALTER TABLE attendance_settings ADD CONSTRAINT attendance_settings_place_method
  CHECK (default_place_rule = 'remote' OR ip_restriction_enabled OR location_restriction_enabled);
--> statement-breakpoint
ALTER TABLE attendance_work_assignments
  ADD COLUMN start_minute smallint CHECK (start_minute IS NULL OR start_minute BETWEEN 0 AND 1439);
--> statement-breakpoint
CREATE TABLE attendance_place_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  rule text NOT NULL CHECK (rule IN ('office', 'remote', 'hybrid')),
  effective_from date NOT NULL,
  effective_to date CHECK (effective_to IS NULL OR effective_to >= effective_from),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, employee_id, effective_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE TABLE attendance_place_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  record_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('clock_in', 'clock_out')),
  rule text NOT NULL CHECK (rule IN ('office', 'remote', 'hybrid')),
  place text CHECK (place IS NULL OR place IN ('office', 'home', 'field')),
  verified boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('none', 'pending', 'approved', 'rejected')),
  reason text CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 2 AND 300),
  requested_by uuid NOT NULL,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR char_length(decision_note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, record_id, kind),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, record_id) REFERENCES attendance_records(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users(tenant_id, id),
  -- 원격은 장소가 없고, 출근 전용은 사무실뿐이며, 혼합은 반드시 고른다.
  CHECK ((rule = 'remote' AND place IS NULL) OR (rule = 'office' AND place IS NOT DISTINCT FROM 'office') OR (rule = 'hybrid' AND place IS NOT NULL)),
  -- 사무실 체크는 확인됐거나 사유가 있어야 하고, 사유가 있으면 승인 절차를 거친다.
  CHECK (verified = false OR place IS NOT DISTINCT FROM 'office'),
  CHECK ((status = 'none') = (verified OR place IS DISTINCT FROM 'office')),
  CHECK ((status = 'none') = (reason IS NULL)),
  CHECK (status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND decided_by <> requested_by)),
  CHECK (status IN ('approved', 'rejected') OR (decided_by IS NULL AND decided_at IS NULL AND decision_note IS NULL)),
  CHECK (status <> 'rejected' OR char_length(btrim(coalesce(decision_note, ''))) >= 1)
);
--> statement-breakpoint
CREATE INDEX attendance_place_checks_pending
  ON attendance_place_checks(tenant_id, created_at) WHERE status = 'pending';
--> statement-breakpoint
CREATE TABLE attendance_location_consents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('agreed', 'declined', 'paused', 'withdrawn')),
  notice_version text NOT NULL CHECK (char_length(notice_version) BETWEEN 1 AND 40),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX attendance_location_consents_emp ON attendance_location_consents(tenant_id, employee_id, id DESC);
--> statement-breakpoint
CREATE TABLE attendance_location_usages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('clock_in', 'clock_out')),
  matched boolean NOT NULL,
  used_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX attendance_location_usages_emp ON attendance_location_usages(tenant_id, employee_id, id DESC);
--> statement-breakpoint
CREATE INDEX attendance_location_usages_used_at ON attendance_location_usages(used_at);
--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY[
    'attendance_place_assignments',
    'attendance_place_checks',
    'attendance_location_consents',
    'attendance_location_usages'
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
GRANT SELECT, INSERT ON attendance_place_assignments, attendance_place_checks, attendance_location_consents, attendance_location_usages TO app_user;
--> statement-breakpoint
GRANT UPDATE (effective_to) ON attendance_place_assignments TO app_user;
--> statement-breakpoint
GRANT UPDATE (status, decided_by, decided_at, decision_note) ON attendance_place_checks TO app_user;
--> statement-breakpoint
CREATE POLICY user_scope ON attendance_place_assignments AS RESTRICTIVE FOR SELECT TO app_user
  USING (public.app_is_system() OR public.app_attendance_hr(employee_id)
    OR employee_id = public.app_attendance_self_employee() OR public.app_attendance_leader(employee_id));
--> statement-breakpoint
CREATE POLICY write_hr ON attendance_place_assignments AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_attendance_hr(employee_id));
--> statement-breakpoint
CREATE POLICY update_hr ON attendance_place_assignments AS RESTRICTIVE FOR UPDATE TO app_user
  USING (public.app_attendance_hr(employee_id)) WITH CHECK (public.app_attendance_hr(employee_id));
--> statement-breakpoint
CREATE POLICY user_scope ON attendance_place_checks AS RESTRICTIVE FOR SELECT TO app_user
  USING (public.app_is_system() OR public.app_attendance_hr(employee_id)
    OR employee_id = public.app_attendance_self_employee() OR public.app_attendance_leader(employee_id));
--> statement-breakpoint
CREATE POLICY insert_self ON attendance_place_checks AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (public.app_is_system() OR (
    requested_by = public.app_user_id()
    AND employee_id = public.app_attendance_self_employee()
    AND status IN ('none', 'pending')
    AND EXISTS (SELECT 1 FROM public.attendance_records r WHERE r.id = record_id AND r.employee_id = attendance_place_checks.employee_id)
  ));
--> statement-breakpoint
CREATE POLICY decide_pending ON attendance_place_checks AS RESTRICTIVE FOR UPDATE TO app_user
  USING (status = 'pending' AND public.app_attendance_can_approve(employee_id, requested_by))
  WITH CHECK (status IN ('approved', 'rejected') AND decided_by = public.app_user_id()
    AND public.app_attendance_can_approve(employee_id, requested_by));
--> statement-breakpoint
-- 위치 동의와 이용 기록은 본인만 본다(HR·리더·관리자 비공개).
CREATE POLICY self_only ON attendance_location_consents AS RESTRICTIVE TO app_user
  USING (employee_id = public.app_attendance_self_employee())
  WITH CHECK (employee_id = public.app_attendance_self_employee() AND created_by = public.app_user_id());
--> statement-breakpoint
CREATE POLICY self_only ON attendance_location_usages AS RESTRICTIVE TO app_user
  USING (employee_id = public.app_attendance_self_employee())
  WITH CHECK (employee_id = public.app_attendance_self_employee());
--> statement-breakpoint
-- 철회: 본인의 위치 이용 기록과 출퇴근 기록에 남은 위치 확인 결과를 지운다. 출퇴근 시각은 그대로 둔다.
CREATE FUNCTION app_attendance_erase_my_location() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE me uuid := public.app_attendance_self_employee();
BEGIN
  IF me IS NULL OR NOT public.app_attendance_actor() THEN
    RAISE EXCEPTION 'attendance location erase denied' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.attendance_location_usages u
    WHERE u.tenant_id = public.app_tenant_id() AND u.employee_id = me;
  UPDATE public.attendance_records r SET location_verified = NULL, location_label = NULL
    WHERE r.tenant_id = public.app_tenant_id() AND r.employee_id = me
      AND (r.location_verified IS NOT NULL OR r.location_label IS NOT NULL);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_attendance_erase_my_location() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_attendance_erase_my_location() TO app_user;
