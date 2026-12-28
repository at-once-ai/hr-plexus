-- D4: 고객사별 허용 집계만 반환한다. 원본 인사·계정·크레딧 행은 함수 밖으로 나오지 않는다.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_tenant_metrics_owner') THEN
    CREATE ROLE operator_tenant_metrics_owner NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE operator_tenant_metrics_owner
  NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN;
--> statement-breakpoint
DO $$ DECLARE r record; BEGIN
  SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolcanlogin, rolreplication, rolbypassrls
    INTO r FROM pg_roles WHERE rolname = 'operator_tenant_metrics_owner';
  IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolcanlogin OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'operator_tenant_metrics_owner must not have elevated role attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE member = r.oid OR (roleid = r.oid AND (inherit_option OR set_option))
  ) THEN
    RAISE EXCEPTION 'operator_tenant_metrics_owner must not have active role memberships';
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM operator_tenant_metrics_owner;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM operator_tenant_metrics_owner;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM operator_tenant_metrics_owner;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA public TO operator_tenant_metrics_owner;
--> statement-breakpoint
GRANT SELECT (id, timezone) ON tenants TO operator_tenant_metrics_owner;
--> statement-breakpoint
GRANT SELECT (tenant_id, employee_id, dimension, slot, text_value, ended, effective_from, effective_to, active, created_at)
  ON emp_facts TO operator_tenant_metrics_owner;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON users TO operator_tenant_metrics_owner;
--> statement-breakpoint
GRANT SELECT (tenant_id, billing_month, credits) ON credit_usages TO operator_tenant_metrics_owner;
--> statement-breakpoint
CREATE POLICY operator_tenant_metrics_select ON tenants FOR SELECT TO operator_tenant_metrics_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_tenant_metrics_select ON emp_facts FOR SELECT TO operator_tenant_metrics_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_tenant_metrics_select ON users FOR SELECT TO operator_tenant_metrics_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_tenant_metrics_select ON credit_usages FOR SELECT TO operator_tenant_metrics_owner USING (true);
--> statement-breakpoint
CREATE FUNCTION operator_tenant_metrics(p_tenant_id uuid)
RETURNS TABLE (headcount bigint, account_count bigint, credits_this_month bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  tenant_timezone text;
  local_today date;
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN;
  END IF;

  SELECT t.timezone, (now() AT TIME ZONE t.timezone)::date
    INTO tenant_timezone, local_today
    FROM public.tenants t WHERE t.id = p_tenant_id;
  IF tenant_timezone IS NULL THEN
    RAISE EXCEPTION 'unknown operator tenant' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH latest_status AS (
    SELECT DISTINCT ON (f.employee_id, f.slot)
      f.employee_id, f.dimension, f.text_value, f.ended
    FROM public.emp_facts f
    WHERE f.tenant_id = p_tenant_id
      AND f.active
      AND f.effective_from <= local_today
      AND (f.effective_to IS NULL OR f.effective_to >= local_today)
    ORDER BY f.employee_id, f.slot, f.effective_from DESC, f.created_at DESC
  )
  SELECT
    (SELECT count(*) FROM latest_status s
      WHERE s.dimension = 'status' AND NOT s.ended AND s.text_value IN ('active', 'leave')),
    (SELECT count(*) FROM public.users u WHERE u.tenant_id = p_tenant_id),
    (SELECT COALESCE(sum(c.credits), 0)::bigint FROM public.credit_usages c
      WHERE c.tenant_id = p_tenant_id
        AND c.billing_month = date_trunc('month', local_today)::date);
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_tenant_metrics_owner TO %I WITH SET TRUE, INHERIT FALSE', current_user);
  END IF;
END $$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_metrics(uuid) OWNER TO operator_tenant_metrics_owner;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE SET OPTION FOR operator_tenant_metrics_owner FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_tenant_metrics_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_metrics(uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_metrics(uuid) TO operator_auth;
