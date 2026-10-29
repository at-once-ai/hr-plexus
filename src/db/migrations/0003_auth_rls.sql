-- 0-3 인증·권한·감사로그 (PRD 14.4-10)
-- 계정과 사원 연결 외래키
ALTER TABLE users ADD CONSTRAINT users_employee_id_fk FOREIGN KEY (employee_id) REFERENCES employees(id);
--> statement-breakpoint
-- 접속 문맥: withContext가 트랜잭션마다 지정한다.
-- app.tenant_id(고객사), app.actor('system' 또는 'user'), app.user_id, app.today(오늘), app.as_of(조회 기준일)
CREATE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;
--> statement-breakpoint
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;
--> statement-breakpoint
CREATE FUNCTION app_is_system() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.actor', true), '') = 'system'
$$;
--> statement-breakpoint
-- 고객사 시간대 기준 오늘(PRD 14.4-2)
CREATE FUNCTION app_today() RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(
    nullif(current_setting('app.today', true), '')::date,
    (now() AT TIME ZONE (SELECT timezone FROM tenants WHERE id = app_tenant_id()))::date
  )
$$;
--> statement-breakpoint
-- 그 날짜에 효력이 있는 사원 항목(core-hr/queries.ts loadEmployeeStates와 같은 규칙).
-- 아래 정의자 함수 안에서만 쓴다.
CREATE FUNCTION app_emp_state(p_tenant uuid, p_date date, p_employee uuid DEFAULT NULL)
RETURNS TABLE (employee_id uuid, dimension emp_dimension, text_value text, org_id uuid, code_id uuid)
LANGUAGE sql STABLE AS $$
  SELECT s.employee_id, s.dimension, s.text_value, s.org_id, s.code_id
  FROM (
    SELECT DISTINCT ON (f.employee_id, f.slot)
      f.employee_id, f.dimension, f.text_value, f.org_id, f.code_id, f.ended
    FROM emp_facts f
    WHERE f.tenant_id = p_tenant AND f.active
      AND f.effective_from <= p_date
      AND (f.effective_to IS NULL OR f.effective_to >= p_date)
      AND (p_employee IS NULL OR f.employee_id = p_employee)
    ORDER BY f.employee_id, f.slot, f.effective_from DESC, f.created_at DESC
  ) s
  WHERE NOT s.ended
$$;
--> statement-breakpoint
-- 그 날짜에 있는 조직과 상위 조직
CREATE FUNCTION app_org_parent(p_tenant uuid, p_date date)
RETURNS TABLE (org_id uuid, parent_id uuid)
LANGUAGE sql STABLE AS $$
  WITH latest AS (
    SELECT DISTINCT ON (f.org_id, f.dimension) f.org_id, f.dimension, f.text_value, f.ref_org_id
    FROM org_facts f
    WHERE f.tenant_id = p_tenant AND f.active
      AND f.dimension IN ('existence', 'parent')
      AND f.effective_from <= p_date
      AND (f.effective_to IS NULL OR f.effective_to >= p_date)
    ORDER BY f.org_id, f.dimension, f.effective_from DESC, f.created_at DESC
  )
  SELECT e.org_id, p.ref_org_id
  FROM latest e
  LEFT JOIN latest p ON p.org_id = e.org_id AND p.dimension = 'parent'
  WHERE e.dimension = 'existence' AND e.text_value = 'open'
$$;
--> statement-breakpoint
-- 시작 조직들과 그 날짜의 하위 조직 전체
CREATE FUNCTION app_subtree(p_tenant uuid, p_roots uuid[], p_date date) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE o AS (SELECT * FROM app_org_parent(p_tenant, p_date)),
  t(id) AS (
    SELECT unnest(p_roots)
    UNION
    SELECT o.org_id FROM o JOIN t ON o.parent_id = t.id
  )
  SELECT coalesce(array_agg(id), '{}') FROM t
$$;
--> statement-breakpoint
-- 사원이 그 날짜에 조직장을 맡은 조직(주 소속 직책, 겸직 직책)
CREATE FUNCTION app_leader_orgs(p_tenant uuid, p_employee uuid, p_date date) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  WITH s AS (SELECT * FROM app_emp_state(p_tenant, p_date, p_employee))
  SELECT coalesce(array_agg(DISTINCT x.org_id), '{}') FROM (
    SELECT o.org_id FROM s o
    JOIN s d ON d.dimension = 'duty'
    JOIN codes c ON c.id = d.code_id AND c.is_leader
    WHERE o.dimension = 'primary_org'
    UNION
    SELECT s.org_id FROM s JOIN codes c ON c.id = s.code_id AND c.is_leader
    WHERE s.dimension = 'concurrent'
  ) x
  WHERE EXISTS (SELECT 1 FROM s WHERE s.dimension = 'status' AND s.text_value IN ('active', 'leave'))
$$;
--> statement-breakpoint
-- 로그인 사용자가 지정 역할을 가졌는지(p_all_scope: 전사 범위만)
CREATE FUNCTION app_has_role(p_role text, p_all_scope boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_roles r
    WHERE r.tenant_id = app_tenant_id() AND r.user_id = app_user_id()
      AND r.role::text = p_role AND (NOT p_all_scope OR r.scope = 'all')
  )
$$;
--> statement-breakpoint
-- 로그인 사용자의 조직 범위. NULL이면 전사(경영진, 전사 범위 HR).
-- 시작 조직은 오늘 기준(리더 직책, HR 지정 조직), 하위 조직은 조회 기준일 기준(PRD 14.4-10)
CREATE FUNCTION app_scope_orgs() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_user uuid := app_user_id();
  v_emp uuid;
  v_today date;
  v_roots uuid[];
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN '{}'; END IF;
  SELECT u.employee_id INTO v_emp FROM users u WHERE u.id = v_user AND u.tenant_id = v_tenant;
  IF NOT FOUND THEN RETURN '{}'; END IF;
  IF app_has_role('executive') OR app_has_role('hr', true) THEN RETURN NULL; END IF;
  v_today := app_today();
  SELECT coalesce(array_agg(x.o), '{}') INTO v_roots FROM (
    SELECT unnest(r.org_ids) AS o FROM user_roles r
    WHERE r.tenant_id = v_tenant AND r.user_id = v_user AND r.role = 'hr' AND r.scope = 'orgs'
  ) x;
  IF v_emp IS NOT NULL THEN
    v_roots := v_roots || app_leader_orgs(v_tenant, v_emp, v_today);
  END IF;
  RETURN app_subtree(v_tenant, v_roots,
    coalesce(nullif(current_setting('app.as_of', true), '')::date, v_today));
END
$$;
--> statement-breakpoint
-- 로그인 사용자가 볼 수 있는 사원: 본인, 조직 범위에 조회 기준일 주 소속인 사원,
-- 본인이 등록한 확정 전 사원. 전사 범위면 고객사 전체.
CREATE FUNCTION app_visible_employees() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_user uuid := app_user_id();
  v_emp uuid;
  v_orgs uuid[];
  v_asof date;
  v_result uuid[];
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN '{}'; END IF;
  SELECT u.employee_id INTO v_emp FROM users u WHERE u.id = v_user AND u.tenant_id = v_tenant;
  IF NOT FOUND THEN RETURN '{}'; END IF;
  v_orgs := app_scope_orgs();
  IF v_orgs IS NULL THEN
    RETURN ARRAY(SELECT e.id FROM employees e WHERE e.tenant_id = v_tenant);
  END IF;
  v_asof := coalesce(nullif(current_setting('app.as_of', true), '')::date, app_today());
  SELECT coalesce(array_agg(DISTINCT y.x), '{}') INTO v_result FROM (
    SELECT v_emp AS x WHERE v_emp IS NOT NULL
    UNION
    SELECT s.employee_id FROM app_emp_state(v_tenant, v_asof) s
    WHERE s.dimension = 'primary_org' AND s.org_id = ANY (v_orgs)
    UNION
    SELECT e.id FROM employees e
    WHERE e.tenant_id = v_tenant AND NOT e.registered AND e.created_by = v_user
  ) y;
  RETURN v_result;
END
$$;
--> statement-breakpoint
-- 조직도 전사 공개(PRD 14.4-10): 켜져 있으면 재직자의 이름·소속·직위·직책만 돌려준다.
CREATE FUNCTION app_directory(p_date date)
RETURNS TABLE (employee_id uuid, name text, primary_org_id uuid, position_id uuid, duty_id uuid, concurrents jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH s AS (SELECT * FROM app_emp_state(app_tenant_id(), p_date)),
  x AS (
    SELECT s.employee_id,
      (array_agg(s.org_id) FILTER (WHERE s.dimension = 'primary_org'))[1] AS primary_org_id,
      (array_agg(s.code_id) FILTER (WHERE s.dimension = 'position'))[1] AS position_id,
      (array_agg(s.code_id) FILTER (WHERE s.dimension = 'duty'))[1] AS duty_id,
      coalesce(jsonb_agg(jsonb_build_object('orgId', s.org_id, 'dutyId', s.code_id))
        FILTER (WHERE s.dimension = 'concurrent'), '[]') AS concurrents,
      bool_or(s.dimension = 'status' AND s.text_value IN ('active', 'leave')) AS employed
    FROM s GROUP BY s.employee_id
  )
  SELECT e.id, e.name, x.primary_org_id, x.position_id, x.duty_id, x.concurrents
  FROM employees e JOIN x ON x.employee_id = e.id
  WHERE e.tenant_id = app_tenant_id() AND x.employed
    AND (app_user_id() IS NOT NULL OR app_is_system())
    AND (SELECT t.directory_public FROM tenants t WHERE t.id = app_tenant_id())
$$;
--> statement-breakpoint
-- 시스템 관리자의 계정 연결용 사원 목록: 사번·이름·오늘 소속만(PRD 14.4-10)
CREATE FUNCTION app_employee_picker()
RETURNS TABLE (employee_id uuid, emp_no text, name text, primary_org_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.id, e.emp_no, e.name,
    (array_agg(s.org_id) FILTER (WHERE s.dimension = 'primary_org'))[1]
  FROM employees e
  LEFT JOIN app_emp_state(app_tenant_id(), app_today()) s ON s.employee_id = e.id
  WHERE e.tenant_id = app_tenant_id() AND e.registered
    AND (app_is_system() OR app_has_role('sysadmin'))
  GROUP BY e.id
$$;
--> statement-breakpoint
-- 로그인 전(고객사를 모를 때) 이메일·세션 토큰으로 계정을 찾는다
CREATE FUNCTION auth_find_user(p_email text) RETURNS TABLE (user_id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.tenant_id FROM users u WHERE lower(u.email) = lower(p_email)
$$;
--> statement-breakpoint
CREATE FUNCTION auth_find_session(p_token_hash text)
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.user_id, s.tenant_id FROM sessions s WHERE s.token_hash = p_token_hash
$$;
--> statement-breakpoint
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON users USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON user_roles USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON sessions USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_logs USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
-- 처리 주체 확인: 시스템 처리이거나, 로그인 사용자가 지정한 고객사의 계정이어야 한다
CREATE FUNCTION app_actor_ok() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_is_system() OR EXISTS (
    SELECT 1 FROM users u WHERE u.id = app_user_id() AND u.tenant_id = app_tenant_id()
  )
$$;
--> statement-breakpoint
-- 모든 테이블: 처리 주체가 확인되지 않으면 아무것도 보이지 않는다
CREATE POLICY actor_required ON tenants AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON codes AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON changes AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON organizations AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON org_facts AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON employees AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON emp_facts AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON corrections AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON users AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON user_roles AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON sessions AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY actor_required ON audit_logs AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
-- 사원 데이터: 볼 수 있는 사원만(PRD 14.4-10, DB 단계 차단)
CREATE POLICY user_scope ON employees AS RESTRICTIVE
  USING (app_is_system() OR id = ANY ((SELECT app_visible_employees())::uuid[])
    OR (NOT registered AND created_by = app_user_id()));
--> statement-breakpoint
CREATE POLICY user_scope ON emp_facts AS RESTRICTIVE
  USING (app_is_system() OR employee_id = ANY ((SELECT app_visible_employees())::uuid[]));
--> statement-breakpoint
CREATE POLICY user_scope ON corrections AS RESTRICTIVE
  USING (app_is_system() OR (app_has_role('hr') AND (
    app_has_role('hr', true) OR target_type = 'org_fact'
    OR target_id = ANY ((SELECT app_visible_employees())::uuid[])
    OR EXISTS (SELECT 1 FROM emp_facts f WHERE f.id = corrections.target_id))));
--> statement-breakpoint
-- 쓰기: 인사 데이터는 HR 담당자, 조직·코드표는 전사 범위 HR, 계정·설정은 시스템 관리자
CREATE POLICY write_role_insert ON changes AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_update ON changes AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_delete ON changes AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_insert ON employees AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_update ON employees AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_delete ON employees AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_insert ON emp_facts AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_update ON emp_facts AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_delete ON emp_facts AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_insert ON corrections AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_update ON corrections AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_delete ON corrections AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('hr'));
--> statement-breakpoint
CREATE POLICY write_role_insert ON organizations AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_update ON organizations AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_delete ON organizations AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_insert ON org_facts AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_update ON org_facts AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_delete ON org_facts AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_insert ON codes AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_update ON codes AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_delete ON codes AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('hr', true));
--> statement-breakpoint
CREATE POLICY write_role_insert ON users AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_update ON users AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_delete ON users AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_insert ON user_roles AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_update ON user_roles AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_delete ON user_roles AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_insert ON tenants AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_update ON tenants AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY write_role_delete ON tenants AS RESTRICTIVE FOR DELETE USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY read_own ON users AS RESTRICTIVE FOR SELECT
  USING (app_is_system() OR id = app_user_id() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY read_own ON user_roles AS RESTRICTIVE FOR SELECT
  USING (app_is_system() OR user_id = app_user_id() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY system_only ON sessions AS RESTRICTIVE USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
CREATE POLICY admin_read ON audit_logs AS RESTRICTIVE FOR SELECT
  USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
-- 감사 로그는 추가만 할 수 있다
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM app_user;
--> statement-breakpoint
-- 건 작성·확정·반려·취소와 정정은 DB에서 자동으로 감사 로그에 남긴다(빠뜨릴 수 없음)
CREATE FUNCTION audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit_logs (tenant_id, action, target_type, target_id, detail)
    VALUES (NEW.tenant_id, 'change.create', 'change', NEW.id, jsonb_build_object(
      'kind', NEW.kind, 'effectiveDate', NEW.effective_date, 'title', NEW.title,
      'createdBy', NEW.created_by));
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO audit_logs (tenant_id, action, target_type, target_id, detail)
    VALUES (NEW.tenant_id,
      'change.' || CASE NEW.status WHEN 'confirmed' THEN 'confirm' WHEN 'rejected' THEN 'reject'
        WHEN 'cancelled' THEN 'cancel' ELSE NEW.status::text END,
      'change', NEW.id, jsonb_build_object(
        'before', OLD.status, 'after', NEW.status, 'kind', NEW.kind,
        'effectiveDate', NEW.effective_date, 'createdBy', NEW.created_by,
        'decidedBy', NEW.decided_by));
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_change AFTER INSERT OR UPDATE ON changes FOR EACH ROW EXECUTE FUNCTION audit_change();
--> statement-breakpoint
CREATE FUNCTION audit_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_logs (tenant_id, action, target_type, target_id, detail)
  VALUES (NEW.tenant_id, 'correction', NEW.target_type, NEW.target_id, jsonb_build_object(
    'field', NEW.field, 'before', NEW.before_value, 'after', NEW.after_value,
    'reason', NEW.reason, 'correctedBy', NEW.corrected_by));
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_correction AFTER INSERT ON corrections FOR EACH ROW EXECUTE FUNCTION audit_correction();
