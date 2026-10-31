-- 0-6 구독·AI 크레딧 기록 (PRD 14.4-14)
ALTER TABLE credit_usages ADD CONSTRAINT credit_usages_user_fk FOREIGN KEY (user_id) REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE credit_usages ADD CONSTRAINT credit_usages_corrects_fk FOREIGN KEY (corrects_id) REFERENCES credit_usages(id);
--> statement-breakpoint
ALTER TABLE module_subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON module_subscriptions USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON module_subscriptions AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
-- 구독 기간은 시스템 관리자가 읽기만 하고, 만들고 바꾸는 것은 운영사(시스템 처리)만
CREATE POLICY admin_read ON module_subscriptions AS RESTRICTIVE FOR SELECT
  USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY system_insert ON module_subscriptions AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system());
--> statement-breakpoint
CREATE POLICY system_update ON module_subscriptions AS RESTRICTIVE FOR UPDATE USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
CREATE POLICY system_delete ON module_subscriptions AS RESTRICTIVE FOR DELETE USING (app_is_system());
--> statement-breakpoint
-- 그 날짜에 이 고객사가 그 모듈을 구독 중인가. 모든 역할이 기능을 쓰기 전에 확인하므로 정의자 함수로 둔다.
CREATE FUNCTION app_module_subscribed(p_module text, p_date date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_actor_ok() AND EXISTS (
    SELECT 1 FROM module_subscriptions s
    WHERE s.tenant_id = app_tenant_id() AND s.module::text = p_module
      AND s.start_date <= p_date AND (s.end_date IS NULL OR s.end_date >= p_date)
  )
$$;
--> statement-breakpoint
ALTER TABLE credit_usages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON credit_usages USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON credit_usages AS RESTRICTIVE USING ((SELECT app_actor_ok())) WITH CHECK ((SELECT app_actor_ok()));
--> statement-breakpoint
CREATE POLICY admin_read ON credit_usages AS RESTRICTIVE FOR SELECT
  USING (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
-- 사용 기록은 본인 이름으로, 오늘 구독 중인 모듈에만. 바로잡기는 운영사(시스템 처리)만
CREATE POLICY insert_rule ON credit_usages AS RESTRICTIVE FOR INSERT WITH CHECK (
  app_is_system()
  OR (kind = 'use' AND user_id = app_user_id() AND app_module_subscribed(module::text, app_today()))
);
--> statement-breakpoint
-- 크레딧 기록은 과금 근거라 추가만 할 수 있다
REVOKE UPDATE, DELETE, TRUNCATE ON credit_usages FROM app_user;
