-- D8: 운영사 크레딧 내역은 허용 열만 읽고 사용자·사유·자유 입력 기능명은 공개하지 않는다.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_credit_reader') THEN
    CREATE ROLE operator_credit_reader NOLOGIN BYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE operator_credit_reader
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN NOREPLICATION BYPASSRLS;
--> statement-breakpoint
DO $$ DECLARE owner_oid oid; BEGIN
  SELECT oid INTO owner_oid FROM pg_roles WHERE rolname = 'operator_credit_reader';
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = owner_oid OR member = owner_oid) THEN
    RAISE EXCEPTION 'operator_credit_reader must not have role memberships';
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM operator_credit_reader;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM operator_credit_reader;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM operator_credit_reader;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA public TO operator_credit_reader;
--> statement-breakpoint
GRANT SELECT (id, timezone) ON tenants TO operator_credit_reader;
--> statement-breakpoint
GRANT SELECT (id, tenant_id, kind, module, credits, billing_month, corrects_id, occurred_at)
  ON credit_usages TO operator_credit_reader;
--> statement-breakpoint
CREATE FUNCTION operator_tenant_credit_months(p_tenant uuid)
RETURNS TABLE(billing_month date, module module_kind, used bigint, corrected bigint, total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET row_security = off AS $$
  SELECT c.billing_month, c.module,
    coalesce(sum(c.credits) FILTER (WHERE c.kind = 'use'), 0)::bigint,
    coalesce(sum(c.credits) FILTER (WHERE c.kind = 'correction'), 0)::bigint,
    coalesce(sum(c.credits), 0)::bigint
  FROM credit_usages c
  WHERE c.tenant_id = p_tenant
  GROUP BY c.billing_month, c.module
  ORDER BY c.billing_month DESC, c.module
$$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_credit_months(uuid) OWNER TO operator_credit_reader;
--> statement-breakpoint
CREATE FUNCTION operator_tenant_credit_entries(p_tenant uuid, p_month date, p_offset integer, p_limit integer)
RETURNS TABLE(entry_id uuid, kind credit_entry_kind, module module_kind, feature text,
  credits integer, remaining_credits integer, billing_month date, occurred_at timestamptz,
  corrects_id uuid, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET row_security = off AS $$
BEGIN
  IF p_month IS NULL OR extract(day from p_month) <> 1 OR p_offset < 0 OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid operator credit query' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT c.id, c.kind, c.module, '기타 기능'::text,
    c.credits,
    CASE WHEN c.kind = 'use' THEN c.credits + coalesce((
      SELECT sum(x.credits)::int FROM credit_usages x
      WHERE x.tenant_id = p_tenant AND x.corrects_id = c.id
    ), 0) ELSE NULL END,
    c.billing_month, c.occurred_at, c.corrects_id,
    count(*) OVER ()
  FROM credit_usages c
  WHERE c.tenant_id = p_tenant AND c.billing_month = p_month
  ORDER BY c.occurred_at DESC, c.id
  OFFSET p_offset LIMIT p_limit;
END $$;
--> statement-breakpoint
ALTER FUNCTION operator_tenant_credit_entries(uuid, date, integer, integer) OWNER TO operator_credit_reader;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM operator_credit_reader;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_credit_months(uuid) FROM PUBLIC, app_user;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_tenant_credit_entries(uuid, date, integer, integer) FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_credit_months(uuid) TO operator_auth;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION operator_tenant_credit_entries(uuid, date, integer, integer) TO operator_auth;
