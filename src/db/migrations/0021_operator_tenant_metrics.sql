-- D4: 고객사별 허용 집계만 반환한다. 원본 인사·계정·크레딧 행은 함수 밖으로 나오지 않는다.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_tenant_metrics_owner') THEN
    CREATE ROLE operator_tenant_metrics_owner NOLOGIN BYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE operator_tenant_metrics_owner
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN NOREPLICATION BYPASSRLS;
--> statement-breakpoint
DO $$ DECLARE owner_oid oid; BEGIN
  SELECT oid INTO owner_oid FROM pg_roles WHERE rolname = 'operator_tenant_metrics_owner';
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = owner_oid OR member = owner_oid) THEN
    RAISE EXCEPTION 'operator_tenant_metrics_owner must not have role memberships';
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
CREATE FUNCTION operator_tenant_metrics(p_tenant_id uuid)
RETURNS TABLE (headcount bigint, account_count bigint, credits_this_month bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET row_security = off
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
ALTER FUNCTION operator_tenant_metrics(uuid) OWNER TO operator_tenant_metrics_owner;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_tenant_metrics_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_metrics(uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_metrics(uuid) TO operator_auth;
