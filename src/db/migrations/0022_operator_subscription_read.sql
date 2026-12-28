-- D4: 구독 기간은 운영사 콘솔에 필요한 최소 필드만 별도 함수로 반환한다.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_subscription_reader') THEN
    CREATE ROLE operator_subscription_reader NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE operator_subscription_reader
  NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN;
--> statement-breakpoint
DO $$ DECLARE r record; BEGIN
  SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolcanlogin, rolreplication, rolbypassrls
    INTO r FROM pg_roles WHERE rolname = 'operator_subscription_reader';
  IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolcanlogin OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'operator_subscription_reader must not have elevated role attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE member = r.oid OR (roleid = r.oid AND (inherit_option OR set_option))
  ) THEN
    RAISE EXCEPTION 'operator_subscription_reader must not have active role memberships';
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM operator_subscription_reader;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM operator_subscription_reader;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM operator_subscription_reader;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA public TO operator_subscription_reader;
--> statement-breakpoint
GRANT SELECT (id) ON tenants TO operator_subscription_reader;
--> statement-breakpoint
GRANT SELECT (id, tenant_id, module, start_date, end_date) ON module_subscriptions TO operator_subscription_reader;
--> statement-breakpoint
CREATE POLICY operator_subscription_reader_select ON tenants FOR SELECT TO operator_subscription_reader USING (true);
--> statement-breakpoint
CREATE POLICY operator_subscription_reader_select ON module_subscriptions FOR SELECT TO operator_subscription_reader USING (true);
--> statement-breakpoint
CREATE FUNCTION operator_tenant_subscriptions(p_tenant uuid)
RETURNS TABLE(subscription_id uuid, module module_kind, start_date date, end_date date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.module, s.start_date, s.end_date
  FROM module_subscriptions s
  WHERE s.tenant_id = p_tenant
    AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = p_tenant)
  ORDER BY s.module, s.start_date, s.id
$$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT operator_subscription_reader TO %I WITH SET TRUE, INHERIT FALSE', current_user);
  END IF;
END $$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_subscriptions(uuid) OWNER TO operator_subscription_reader;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('REVOKE SET OPTION FOR operator_subscription_reader FROM %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_subscriptions(uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_subscriptions(uuid) TO operator_auth;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_subscription_reader;
