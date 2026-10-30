-- 0-4 이벤트 연동 (PRD 14.4-11)
-- 앱 역할이 이벤트 번호를 쓸 수 있게 한다
GRANT USAGE, SELECT ON SEQUENCE event_seq, event_emit_seq TO app_user;
--> statement-breakpoint
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON events USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON events AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
-- 이벤트 내용(사원 정보 포함)은 시스템 처리만 읽고 쓴다
CREATE POLICY system_only ON events AS RESTRICTIVE USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
ALTER TABLE deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON deliveries USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON deliveries AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
-- 전달 상태는 시스템 처리와 시스템 관리자(다시 보내기)만
CREATE POLICY admin_only ON deliveries AS RESTRICTIVE
  USING (app_is_system() OR app_has_role('sysadmin'))
  WITH CHECK (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
-- 시스템 관리자용 전달 상태 목록: 이벤트 종류·단계·효력일만 보이고 대상과 내용은 보이지 않는다
CREATE FUNCTION app_delivery_list()
RETURNS TABLE (
  delivery_id uuid, subscriber text, status delivery_status, attempts integer,
  next_attempt_at timestamptz, last_error text, done_at timestamptz,
  event_kind event_kind, event_phase event_phase, effective_date date, emitted_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.subscriber, d.status, d.attempts, d.next_attempt_at, d.last_error, d.done_at,
    e.kind, e.phase, e.effective_date, e.emitted_at
  FROM deliveries d JOIN events e ON e.id = d.event_id
  WHERE d.tenant_id = app_tenant_id() AND (app_is_system() OR app_has_role('sysadmin'))
  ORDER BY e.emit_seq, d.subscriber
$$;
