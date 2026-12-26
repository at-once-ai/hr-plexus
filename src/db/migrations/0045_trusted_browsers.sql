-- 인증 앱 번호를 덜 묻기(PRD v1.30.71). second_factor_at은 이번 로그인의 인증 여부, second_factor_code_at은 번호를 실제로 넣은 시각이다.
ALTER TABLE sessions ADD COLUMN second_factor_code_at timestamptz;
--> statement-breakpoint
CREATE TABLE auth_trusted_browsers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  user_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '14 days')
);
--> statement-breakpoint
CREATE INDEX auth_trusted_browsers_user ON auth_trusted_browsers(user_id, created_at);
--> statement-breakpoint
ALTER TABLE auth_trusted_browsers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON auth_trusted_browsers USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON auth_trusted_browsers AS RESTRICTIVE USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
REVOKE ALL ON auth_trusted_browsers FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON auth_trusted_browsers TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON auth_trusted_browsers TO operator_archive_check_owner;
