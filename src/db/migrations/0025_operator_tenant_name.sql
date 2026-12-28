ALTER TABLE tenants
  ADD COLUMN name_version integer NOT NULL DEFAULT 1 CHECK (name_version > 0);
--> statement-breakpoint
GRANT SELECT (name_version) ON tenants TO operator_tenant_reader;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO operator_tenant_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_tenant_reader TO %I WITH SET TRUE, INHERIT FALSE', current_user);
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION operator_tenant_name_version(p_tenant uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.name_version FROM tenants t WHERE t.id = p_tenant
$$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_name_version(uuid) OWNER TO operator_tenant_reader;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_name_version(uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_name_version(uuid) TO operator_auth;
--> statement-breakpoint
CREATE FUNCTION operator_duplicate_tenant_name(p_name text, p_except uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::integer
  FROM tenants t
  WHERE lower(btrim(t.name)) = lower(btrim(p_name))
    AND t.id <> p_except
$$;
--> statement-breakpoint
ALTER FUNCTION operator_duplicate_tenant_name(text, uuid) OWNER TO operator_tenant_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE SET OPTION FOR operator_tenant_reader FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_duplicate_tenant_name(text, uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_duplicate_tenant_name(text, uuid) TO operator_auth;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_tenant_reader;
