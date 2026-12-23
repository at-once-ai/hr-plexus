-- 조직도 전용 최소조회. 사원 RLS/일반 디렉터리의 공개 범위는 변경하지 않는다.
CREATE FUNCTION app_org_diagram_actor_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT app_tenant_id() IS NOT NULL AND (
    app_is_system() OR EXISTS (
      SELECT 1 FROM users u WHERE u.id = app_user_id()
        AND u.tenant_id = app_tenant_id() AND u.disabled_at IS NULL
    )
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_org_diagram_detail_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT app_org_diagram_actor_allowed() AND (
    app_is_system() OR app_has_role('hr') OR app_has_role('executive') OR app_has_role('sysadmin')
    OR EXISTS (
      SELECT 1 FROM users u WHERE u.id = app_user_id() AND u.tenant_id = app_tenant_id()
        AND cardinality(app_leader_orgs(u.tenant_id, u.employee_id, app_today())) > 0
    )
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_org_diagram_counts(p_date date)
RETURNS TABLE (org_id uuid, headcount integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH s AS MATERIALIZED (
    SELECT * FROM app_emp_state(app_tenant_id(), p_date)
    WHERE app_org_diagram_actor_allowed()
  )
  SELECT o.org_id, count(DISTINCT o.employee_id)::integer
  FROM s o JOIN app_org_parent(app_tenant_id(), p_date) n ON n.org_id = o.org_id
  WHERE o.dimension = 'primary_org' AND EXISTS (
    SELECT 1 FROM s status WHERE status.employee_id = o.employee_id
      AND status.dimension = 'status' AND status.text_value IN ('active', 'leave')
  )
  GROUP BY o.org_id
$$;
--> statement-breakpoint
CREATE FUNCTION app_org_diagram_people(p_date date)
RETURNS TABLE (org_id uuid, name text, duty_id uuid, concurrent boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH s AS MATERIALIZED (
    SELECT * FROM app_emp_state(app_tenant_id(), p_date)
    WHERE app_org_diagram_detail_allowed()
  ), employed AS (
    SELECT employee_id FROM s WHERE dimension = 'status' AND text_value IN ('active', 'leave')
  ), entries AS (
    SELECT o.employee_id, o.org_id,
      (SELECT d.code_id FROM s d WHERE d.employee_id = o.employee_id AND d.dimension = 'duty') AS duty_id,
      false AS concurrent
    FROM s o WHERE o.dimension = 'primary_org'
    UNION ALL
    SELECT c.employee_id, c.org_id, c.code_id, true FROM s c WHERE c.dimension = 'concurrent'
  )
  SELECT x.org_id, e.name, x.duty_id, x.concurrent
  FROM entries x JOIN employed active ON active.employee_id = x.employee_id
  JOIN employees e ON e.id = x.employee_id AND e.tenant_id = app_tenant_id()
  JOIN app_org_parent(app_tenant_id(), p_date) o ON o.org_id = x.org_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_org_diagram_actor_allowed() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_org_diagram_detail_allowed() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_org_diagram_counts(date) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_org_diagram_people(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_org_diagram_actor_allowed() TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_org_diagram_detail_allowed() TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_org_diagram_counts(date) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_org_diagram_people(date) TO app_user;
