ALTER TABLE module_subscriptions
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO operator_subscription_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_subscription_reader TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  END IF;
END $$;
--> statement-breakpoint
DROP FUNCTION operator_tenant_subscriptions(uuid);
--> statement-breakpoint
GRANT SELECT (version) ON module_subscriptions TO operator_subscription_reader;
--> statement-breakpoint
CREATE FUNCTION operator_tenant_subscriptions(p_tenant uuid)
RETURNS TABLE(subscription_id uuid, module module_kind, start_date date, end_date date, version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.module, s.start_date, s.end_date, s.version
  FROM module_subscriptions s
  WHERE s.tenant_id = p_tenant
    AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = p_tenant)
  ORDER BY s.module, s.start_date, s.id
$$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_subscriptions(uuid) OWNER TO operator_subscription_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE INHERIT OPTION FOR operator_subscription_reader FROM %I', current_user);
    EXECUTE format('REVOKE SET OPTION FOR operator_subscription_reader FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_subscriptions(uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_subscriptions(uuid) TO operator_auth;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_subscription_reader;
