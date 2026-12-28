-- Custom SQL migration file, put your code below! --
-- 운영사 인증 역할이 접근할 수 있는 고객사 최소 목록만 반환한다.
-- 업무/개인정보 테이블은 조회하지 않으며 입력은 검색어·상태·페이지 상한으로 제한한다.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_tenant_reader') THEN
    CREATE ROLE operator_tenant_reader NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE operator_tenant_reader
  NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN;
--> statement-breakpoint
DO $$ DECLARE r record; BEGIN
  SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolcanlogin, rolreplication, rolbypassrls
    INTO r FROM pg_roles WHERE rolname = 'operator_tenant_reader';
  IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolcanlogin OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'operator_tenant_reader must not have elevated role attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE member = r.oid OR (roleid = r.oid AND (inherit_option OR set_option))
  ) THEN
    RAISE EXCEPTION 'operator_tenant_reader must not have active role memberships';
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM operator_tenant_reader;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM operator_tenant_reader;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM operator_tenant_reader;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA public TO operator_tenant_reader;
--> statement-breakpoint
GRANT SELECT (id, name, created_at, timezone) ON tenants TO operator_tenant_reader;
--> statement-breakpoint
GRANT SELECT (tenant_id, module, start_date, end_date) ON module_subscriptions TO operator_tenant_reader;
--> statement-breakpoint
CREATE POLICY operator_tenant_reader_select ON tenants FOR SELECT TO operator_tenant_reader USING (true);
--> statement-breakpoint
CREATE POLICY operator_tenant_reader_select ON module_subscriptions FOR SELECT TO operator_tenant_reader USING (true);
--> statement-breakpoint
CREATE FUNCTION operator_list_tenants(
  p_search text,
  p_status text,
  p_offset integer,
  p_limit integer
) RETURNS TABLE (
  tenant_id uuid,
  name text,
  opened_on date,
  timezone text,
  tenant_today date,
  status text,
  modules text[],
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_search IS NULL OR char_length(p_search) > 100
    OR p_status IS NULL OR p_status NOT IN ('all', 'active', 'scheduled', 'inactive', 'preparing')
    OR p_offset IS NULL OR p_limit IS NULL
    OR p_offset < 0 OR p_offset > 100000
    OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'invalid operator tenant list arguments' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH base AS (
    SELECT t.id, t.name, ((t.created_at AT TIME ZONE t.timezone)::date) AS opened_on,
      t.timezone, (now() AT TIME ZONE t.timezone)::date AS tenant_today,
      EXISTS (
        SELECT 1 FROM public.module_subscriptions s
        WHERE s.tenant_id = t.id
          AND s.start_date <= (now() AT TIME ZONE t.timezone)::date
          AND (s.end_date IS NULL OR s.end_date >= (now() AT TIME ZONE t.timezone)::date)
      ) AS has_active,
      EXISTS (
        SELECT 1 FROM public.module_subscriptions s
        WHERE s.tenant_id = t.id AND s.start_date > (now() AT TIME ZONE t.timezone)::date
      ) AS has_future,
      EXISTS (SELECT 1 FROM public.module_subscriptions s WHERE s.tenant_id = t.id) AS has_period
    FROM public.tenants t
  ), classified AS (
    SELECT b.*,
      CASE WHEN has_active THEN 'active'
        WHEN has_future THEN 'scheduled'
        WHEN has_period THEN 'inactive'
        ELSE 'preparing' END AS tenant_status
    FROM base b
  ), filtered AS (
    SELECT c.* FROM classified c
    WHERE (p_search = '' OR position(lower(p_search) IN lower(c.name)) > 0
      OR (p_search ~ '^[0-9a-fA-F-]{1,36}$' AND c.id::text LIKE p_search || '%'))
      AND (p_status = 'all' OR c.tenant_status = p_status)
  )
  SELECT page.id, page.name, page.opened_on, page.timezone, page.tenant_today,
    page.tenant_status, COALESCE(page.modules, ARRAY[]::text[]), totals.total_count
  FROM (SELECT count(*) AS total_count FROM filtered) totals
  LEFT JOIN LATERAL (
    SELECT f.id, f.name, f.opened_on, f.timezone, f.tenant_today, f.tenant_status,
      COALESCE((
        SELECT array_agg(DISTINCT s.module::text ORDER BY s.module::text)
        FROM public.module_subscriptions s
        WHERE s.tenant_id = f.id
          AND s.start_date <= f.tenant_today
          AND (s.end_date IS NULL OR s.end_date >= f.tenant_today)
      ), ARRAY[]::text[]) AS modules
    FROM filtered f
    ORDER BY f.opened_on, f.id
    OFFSET p_offset LIMIT p_limit
  ) page ON true;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_tenant_reader TO %I WITH SET TRUE, INHERIT FALSE', current_user);
  END IF;
END $$;
--> statement-breakpoint
ALTER FUNCTION operator_list_tenants(text, text, integer, integer) OWNER TO operator_tenant_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE SET OPTION FOR operator_tenant_reader FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_tenant_reader;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_list_tenants(text, text, integer, integer) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_list_tenants(text, text, integer, integer) TO operator_auth;
