ALTER TABLE tenants
  ADD COLUMN archived_at timestamptz;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_archive_check_owner') THEN
    CREATE ROLE operator_archive_check_owner NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE operator_archive_check_owner
  NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN;
--> statement-breakpoint
DO $$ DECLARE r record; BEGIN
  SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolcanlogin, rolreplication, rolbypassrls
    INTO r FROM pg_roles WHERE rolname = 'operator_archive_check_owner';
  IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolcanlogin OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'operator_archive_check_owner must not have elevated role attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE member = r.oid OR (roleid = r.oid AND (inherit_option OR set_option))
  ) THEN
    RAISE EXCEPTION 'operator_archive_check_owner must not have active role memberships';
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM operator_archive_check_owner;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM operator_archive_check_owner;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM operator_archive_check_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_tenant_id() TO operator_archive_check_owner;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA public TO operator_archive_check_owner;
--> statement-breakpoint
DO $$ DECLARE r record; BEGIN
  FOR r IN
    SELECT n.nspname, c.relname, c.relrowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
        AND a.attname = 'tenant_id' AND NOT a.attisdropped)
  LOOP
    EXECUTE format('GRANT SELECT (tenant_id) ON %I.%I TO operator_archive_check_owner', r.nspname, r.relname);
    IF r.relrowsecurity AND NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = r.nspname AND tablename = r.relname AND policyname = 'operator_archive_check_select'
    ) THEN
      EXECUTE format(
        'CREATE POLICY operator_archive_check_select ON %I.%I FOR SELECT TO operator_archive_check_owner USING (true)',
        r.nspname, r.relname
      );
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
CREATE FUNCTION operator_tenant_has_nonbootstrap_rows(p_tenant uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; found_rows boolean;
BEGIN
  IF p_tenant IS NULL OR p_tenant IS DISTINCT FROM public.app_tenant_id() THEN
    RAISE EXCEPTION 'tenant context mismatch' USING ERRCODE = '42501';
  END IF;
  FOR r IN
    SELECT n.nspname, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname NOT IN (
        'tenants', 'users', 'user_roles', 'sessions', 'module_subscriptions',
        'organizations', 'org_facts', 'changes', 'audit_logs', 'credit_usages',
        'operator_action_requests'
      )
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
        AND a.attname = 'tenant_id' AND NOT a.attisdropped)
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE tenant_id = $1)', r.nspname, r.relname)
      INTO found_rows USING p_tenant;
    IF found_rows THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_archive_check_owner TO %I WITH SET TRUE, INHERIT FALSE', current_user);
  END IF;
END $$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_has_nonbootstrap_rows(uuid) OWNER TO operator_archive_check_owner;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE SET OPTION FOR operator_archive_check_owner FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_archive_check_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_has_nonbootstrap_rows(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_has_nonbootstrap_rows(uuid) TO app_user;
--> statement-breakpoint
GRANT SELECT (archived_at) ON tenants TO operator_tenant_reader;
--> statement-breakpoint
GRANT SELECT (archived_at) ON tenants TO operator_subscription_reader, operator_credit_reader;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO operator_tenant_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_tenant_reader TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION operator_list_tenants(
  p_search text, p_status text, p_offset integer, p_limit integer
) RETURNS TABLE (
  tenant_id uuid, name text, opened_on date, timezone text, tenant_today date,
  status text, modules text[], total_count bigint
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_search IS NULL OR char_length(p_search) > 100
    OR p_status IS NULL OR p_status NOT IN ('all', 'active', 'scheduled', 'inactive', 'preparing', 'archived')
    OR p_offset IS NULL OR p_limit IS NULL OR p_offset < 0 OR p_offset > 100000
    OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'invalid operator tenant list arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH base AS (
    SELECT t.id, t.name, t.archived_at, ((t.created_at AT TIME ZONE t.timezone)::date) opened_on,
      t.timezone, (now() AT TIME ZONE t.timezone)::date tenant_today,
      EXISTS (SELECT 1 FROM public.module_subscriptions s WHERE s.tenant_id=t.id
        AND s.start_date <= (now() AT TIME ZONE t.timezone)::date
        AND (s.end_date IS NULL OR s.end_date >= (now() AT TIME ZONE t.timezone)::date)) has_active,
      EXISTS (SELECT 1 FROM public.module_subscriptions s WHERE s.tenant_id=t.id
        AND s.start_date > (now() AT TIME ZONE t.timezone)::date) has_future,
      EXISTS (SELECT 1 FROM public.module_subscriptions s WHERE s.tenant_id=t.id) has_period
    FROM public.tenants t
  ), classified AS (
    SELECT b.*, CASE WHEN archived_at IS NOT NULL THEN 'archived'
      WHEN has_active THEN 'active' WHEN has_future THEN 'scheduled'
      WHEN has_period THEN 'inactive' ELSE 'preparing' END tenant_status
    FROM base b
  ), filtered AS (
    SELECT c.* FROM classified c
    WHERE (p_search = '' OR position(lower(p_search) IN lower(c.name)) > 0
      OR (p_search ~ '^[0-9a-fA-F-]{1,36}$' AND c.id::text LIKE p_search || '%'))
      AND (p_status = 'all' OR c.tenant_status = p_status)
  )
  SELECT page.id, page.name, page.opened_on, page.timezone, page.tenant_today,
    page.tenant_status,
    COALESCE((SELECT array_agg(DISTINCT s.module::text ORDER BY s.module::text)
      FROM public.module_subscriptions s WHERE s.tenant_id=page.id
      AND s.start_date <= page.tenant_today AND (s.end_date IS NULL OR s.end_date >= page.tenant_today)), ARRAY[]::text[]),
    totals.total_count
  FROM (SELECT count(*) total_count FROM filtered) totals
  LEFT JOIN LATERAL (
    SELECT f.id, f.name, f.opened_on, f.timezone, f.tenant_today, f.tenant_status
    FROM filtered f ORDER BY f.opened_on, f.id OFFSET p_offset LIMIT p_limit
  ) page ON true;
END $$;
--> statement-breakpoint
ALTER FUNCTION operator_list_tenants(text, text, integer, integer) OWNER TO operator_tenant_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE INHERIT OPTION FOR operator_tenant_reader FROM %I', current_user);
    EXECUTE format('REVOKE SET OPTION FOR operator_tenant_reader FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_tenant_reader;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_actor_ok() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (EXISTS (
    SELECT 1 FROM tenants t
    WHERE t.id = app_tenant_id() AND t.archived_at IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM tenants t WHERE t.id = app_tenant_id()
  )) AND (app_is_system() OR EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = app_user_id() AND u.tenant_id = app_tenant_id()
  ))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION auth_find_user(p_email text)
RETURNS TABLE (user_id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.tenant_id FROM users u
  JOIN tenants t ON t.id = u.tenant_id
  WHERE lower(u.email) = lower(p_email) AND t.archived_at IS NULL
$$;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO operator_subscription_reader, operator_credit_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_subscription_reader TO %I WITH INHERIT TRUE, SET TRUE', current_user);
    EXECUTE format('GRANT operator_credit_reader TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION operator_tenant_subscriptions(p_tenant uuid)
RETURNS TABLE(subscription_id uuid, module module_kind, start_date date, end_date date, version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.module, s.start_date, s.end_date, s.version
  FROM module_subscriptions s
  JOIN tenants t ON t.id = s.tenant_id
  WHERE s.tenant_id = p_tenant AND t.archived_at IS NULL
  ORDER BY s.module, s.start_date, s.id
$$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_subscriptions(uuid) OWNER TO operator_subscription_reader;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION operator_tenant_credit_months(p_tenant uuid)
RETURNS TABLE(billing_month date, module module_kind, used bigint, corrected bigint, total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT c.billing_month, c.module,
    coalesce(sum(c.credits) FILTER (WHERE c.kind = 'use'), 0)::bigint,
    coalesce(sum(c.credits) FILTER (WHERE c.kind = 'correction'), 0)::bigint,
    coalesce(sum(c.credits), 0)::bigint
  FROM credit_usages c JOIN tenants t ON t.id = c.tenant_id
  WHERE c.tenant_id = p_tenant AND t.archived_at IS NULL
  GROUP BY c.billing_month, c.module
  ORDER BY c.billing_month DESC, c.module
$$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_credit_months(uuid) OWNER TO operator_credit_reader;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION operator_tenant_credit_entries(p_tenant uuid, p_month date, p_offset integer, p_limit integer)
RETURNS TABLE(entry_id uuid, kind credit_entry_kind, module module_kind, feature text,
  credits integer, remaining_credits integer, billing_month date, occurred_at timestamptz,
  corrects_id uuid, total_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH filtered AS (
    SELECT c.id, c.kind, c.module, c.credits, c.billing_month, c.occurred_at, c.corrects_id
    FROM credit_usages c JOIN tenants t ON t.id = c.tenant_id
    WHERE c.tenant_id = p_tenant AND c.billing_month = p_month AND t.archived_at IS NULL
  )
  SELECT page.id, page.kind, page.module, '기타 기능'::text,
    page.credits,
    CASE WHEN page.kind = 'use' THEN page.credits + coalesce((
      SELECT sum(x.credits)::int FROM credit_usages x
      WHERE x.tenant_id = p_tenant AND x.corrects_id = page.id
    ), 0) ELSE NULL END,
    page.billing_month, page.occurred_at, page.corrects_id, totals.total_count
  FROM (SELECT count(*) AS total_count FROM filtered) totals
  LEFT JOIN LATERAL (
    SELECT c.id, c.kind, c.module, c.credits, c.billing_month, c.occurred_at, c.corrects_id
    FROM filtered c ORDER BY c.occurred_at DESC, c.id OFFSET p_offset LIMIT p_limit
  ) page ON true
  WHERE p_month IS NOT NULL AND extract(day from p_month) = 1
    AND p_offset >= 0 AND p_limit BETWEEN 1 AND 50
$$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_credit_entries(uuid, date, integer, integer) OWNER TO operator_credit_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE INHERIT OPTION FOR operator_subscription_reader FROM %I', current_user);
    EXECUTE format('REVOKE SET OPTION FOR operator_subscription_reader FROM %I', current_user);
    EXECUTE format('REVOKE INHERIT OPTION FOR operator_credit_reader FROM %I', current_user);
    EXECUTE format('REVOKE SET OPTION FOR operator_credit_reader FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_subscription_reader, operator_credit_reader;
