-- D4: 구독 기간은 운영사 콘솔에 필요한 최소 필드만 별도 함수로 반환한다.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_subscription_reader') THEN
    CREATE ROLE operator_subscription_reader NOLOGIN BYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE operator_subscription_reader
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN NOREPLICATION BYPASSRLS;
--> statement-breakpoint
DO $$ DECLARE owner_oid oid; BEGIN
  SELECT oid INTO owner_oid FROM pg_roles WHERE rolname = 'operator_subscription_reader';
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = owner_oid OR member = owner_oid) THEN
    RAISE EXCEPTION 'operator_subscription_reader must not have role memberships';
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
ALTER FUNCTION operator_tenant_subscriptions(uuid) OWNER TO operator_subscription_reader;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_subscriptions(uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_subscriptions(uuid) TO operator_auth;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_subscription_reader;
