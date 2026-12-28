-- Email-link tokens are bootstrap/authentication artifacts, not customer business data.
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_archive_check_owner TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION operator_tenant_has_nonbootstrap_rows(p_tenant uuid)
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
        'tenants', 'users', 'user_roles', 'sessions', 'auth_email_tokens',
        'module_subscriptions', 'organizations', 'org_facts', 'changes',
        'audit_logs', 'credit_usages', 'operator_action_requests'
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
ALTER FUNCTION operator_tenant_has_nonbootstrap_rows(uuid) OWNER TO operator_archive_check_owner;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE INHERIT OPTION FOR operator_archive_check_owner FROM %I', current_user);
    EXECUTE format('REVOKE SET OPTION FOR operator_archive_check_owner FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_has_nonbootstrap_rows(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_has_nonbootstrap_rows(uuid) TO app_user;
