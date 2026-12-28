-- 1-9 고객센터 연결(S1): 고객사 앱에서 게시 중인 운영사 점검·장애 공지만 읽는 전용 함수.
-- operator_announcements·operator_announcement_requests에 대한 app_user 직접 조회 차단은 유지한다(0028).
CREATE FUNCTION app_published_announcements(p_limit integer DEFAULT 50)
RETURNS TABLE (
  id uuid,
  kind public.operator_announcement_kind,
  title text,
  body text,
  maintenance_start timestamptz,
  maintenance_end timestamptz,
  published_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid;
  v_limit integer;
BEGIN
  v_tenant := public.app_tenant_id();
  IF v_tenant IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.tenants t WHERE t.id = v_tenant AND t.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Support announcements require an active tenant context';
  END IF;
  IF NOT public.app_is_system() AND NOT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.tenant_id = v_tenant
      AND u.id = public.app_user_id()
      AND u.disabled_at IS NULL
      AND NOT u.must_change_password
      AND (
        u.employee_id IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.app_emp_state(u.tenant_id, public.app_today(), u.employee_id) s
          WHERE s.dimension = 'status' AND s.text_value IN ('active', 'leave')
        )
      )
  ) THEN
    RAISE EXCEPTION 'Support announcements require an active tenant user';
  END IF;
  v_limit := least(greatest(coalesce(p_limit, 50), 1), 100);
  RETURN QUERY
  SELECT
    a.id,
    a.kind,
    a.title,
    a.body,
    a.maintenance_start,
    a.maintenance_end,
    a.published_at
  FROM public.operator_announcements a
  WHERE a.status = 'published'
  ORDER BY
    CASE WHEN a.kind = 'incident' THEN 0 ELSE 1 END,
    a.published_at DESC,
    a.id DESC
  LIMIT v_limit;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_published_announcements(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_published_announcements(integer) TO app_user;
