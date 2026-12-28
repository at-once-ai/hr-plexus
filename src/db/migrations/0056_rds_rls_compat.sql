-- Amazon RDS for PostgreSQL 18 비슈퍼유저(rds_superuser: NOSUPERUSER NOBYPASSRLS CREATEROLE) 호환 정비.
-- 1) 기존 PUBLIC(0) 대상 고객사 RLS 정책을 app_user 전용으로 한정한다.
--    (RESTRICTIVE 정책이 BYPASSRLS 없는 운영사 최소 권한 조회 역할까지 차단하지 않도록 분리)
-- 2) 신규 RDS 부트스트랩과 기존 0055 DB 업그레이드(슈퍼유저/비슈퍼유저) 모두에서 BYPASSRLS·row_security=* 설정을 제거하고 명시적 RLS 정책을 동기화한다.
-- 3) 0028~0055에서 추가된 고객사 표에도 operator_archive_check_owner 전용 SELECT 정책을 부여하고, NULL 입력에 대한 fail-closed 검증을 보장한다.
-- 4) 비슈퍼유저 마이그레이션 계정이 app_user·operator_auth로 SET LOCAL ROLE 전환할 수 있게 SET 옵션만 허용한다(INHERIT 금지).
DO $$ DECLARE r record; BEGIN
  FOR r IN
    SELECT n.nspname, c.relname, p.polname
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND p.polroles = ARRAY[0::oid]
  LOOP
    EXECUTE format('ALTER POLICY %I ON %I.%I TO app_user', r.polname, r.nspname, r.relname);
  END LOOP;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    ALTER ROLE operator_tenant_reader NOBYPASSRLS;
    ALTER ROLE operator_tenant_metrics_owner NOBYPASSRLS;
    ALTER ROLE operator_subscription_reader NOBYPASSRLS;
    ALTER ROLE operator_credit_reader NOBYPASSRLS;
    ALTER ROLE operator_archive_check_owner NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
DO $$ DECLARE
  is_super boolean;
  r record;
BEGIN
  SELECT rolsuper INTO is_super FROM pg_roles WHERE rolname = current_user;
  FOR r IN
    SELECT p.oid::regprocedure AS sig, pg_get_userbyid(p.proowner) AS owner_name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND EXISTS (
        SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg
        WHERE cfg LIKE 'row_security=%'
      )
  LOOP
    IF NOT is_super AND r.owner_name <> current_user THEN
      EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE', r.owner_name, current_user);
    END IF;
    EXECUTE format('ALTER FUNCTION %s RESET row_security', r.sig);
    IF NOT is_super AND r.owner_name <> current_user THEN
      EXECUTE format('REVOKE INHERIT OPTION FOR %I FROM %I', r.owner_name, current_user);
      EXECUTE format('REVOKE SET OPTION FOR %I FROM %I', r.owner_name, current_user);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_tenant_id() TO operator_archive_check_owner;
--> statement-breakpoint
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
DO $$ DECLARE r record; BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('tenants', 'operator_tenant_reader_select', 'operator_tenant_reader'),
      ('module_subscriptions', 'operator_tenant_reader_select', 'operator_tenant_reader'),
      ('tenants', 'operator_tenant_metrics_select', 'operator_tenant_metrics_owner'),
      ('emp_facts', 'operator_tenant_metrics_select', 'operator_tenant_metrics_owner'),
      ('users', 'operator_tenant_metrics_select', 'operator_tenant_metrics_owner'),
      ('credit_usages', 'operator_tenant_metrics_select', 'operator_tenant_metrics_owner'),
      ('tenants', 'operator_subscription_reader_select', 'operator_subscription_reader'),
      ('module_subscriptions', 'operator_subscription_reader_select', 'operator_subscription_reader'),
      ('tenants', 'operator_credit_reader_select', 'operator_credit_reader'),
      ('credit_usages', 'operator_credit_reader_select', 'operator_credit_reader')
    ) AS t(tbl, pol, role_name)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = r.tbl AND policyname = r.pol
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO %I USING (true)',
        r.pol, r.tbl, r.role_name
      );
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
DO $$ DECLARE r record; BEGIN
  FOR r IN
    SELECT c.oid AS relid, n.nspname, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND c.relrowsecurity
      AND EXISTS (
        SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      )
  LOOP
    IF has_column_privilege('operator_archive_check_owner', r.relid, 'tenant_id', 'SELECT')
      AND NOT EXISTS (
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
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT app_user TO %I WITH SET TRUE, INHERIT FALSE', current_user);
    EXECUTE format('GRANT operator_auth TO %I WITH SET TRUE, INHERIT FALSE', current_user);
  END IF;
END $$;
--> statement-breakpoint
DO $$ DECLARE r record; BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND EXISTS (
        SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg
        WHERE cfg LIKE 'row_security=%'
      )
  ) THEN
    RAISE EXCEPTION 'public functions must not override row_security';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND p.polroles = ARRAY[0::oid]
  ) THEN
    RAISE EXCEPTION 'public RLS policies must not target PUBLIC directly';
  END IF;
  FOR r IN
    SELECT oid, rolname, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolcanlogin, rolreplication, rolbypassrls
    FROM pg_roles
    WHERE rolname IN (
      'operator_tenant_reader',
      'operator_tenant_metrics_owner',
      'operator_subscription_reader',
      'operator_credit_reader',
      'operator_archive_check_owner'
    )
  LOOP
    IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolcanlogin OR r.rolreplication OR r.rolbypassrls THEN
      RAISE EXCEPTION 'role % must not have elevated role attributes', r.rolname;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_auth_members m
      JOIN pg_roles gm ON gm.oid = m.member
      WHERE m.member = r.oid
         OR (m.roleid = r.oid AND (
           m.inherit_option
           OR m.set_option
           OR (m.admin_option AND NOT gm.rolsuper AND NOT gm.rolcreaterole)
         ))
    ) THEN
      RAISE EXCEPTION 'role % must not have active or unauthorized role memberships', r.rolname;
    END IF;
  END LOOP;
END $$;
