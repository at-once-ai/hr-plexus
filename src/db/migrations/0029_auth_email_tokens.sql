-- 1-6 one-use account invitation and password reset tokens (PRD 14.4-10).
CREATE TABLE auth_email_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  purpose text NOT NULL CHECK (purpose IN ('invite', 'reset')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours'),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);
--> statement-breakpoint
CREATE INDEX auth_email_tokens_user_purpose ON auth_email_tokens(user_id, purpose, created_at DESC);
--> statement-breakpoint
ALTER TABLE auth_email_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON auth_email_tokens
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON auth_email_tokens AS RESTRICTIVE
  USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
REVOKE ALL ON auth_email_tokens FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_email_tokens TO app_user;
--> statement-breakpoint
CREATE FUNCTION auth_find_email_token(p_hash text, p_purpose text, p_now timestamptz)
RETURNS TABLE(tenant_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.tenant_id, t.user_id
  FROM auth_email_tokens t
  JOIN tenants n ON n.id = t.tenant_id
  JOIN users u ON u.id = t.user_id AND u.tenant_id = t.tenant_id
  WHERE t.token_hash = p_hash AND t.purpose = p_purpose
    AND t.consumed_at IS NULL AND t.expires_at > p_now
    AND n.archived_at IS NULL AND u.disabled_at IS NULL
$$;
--> statement-breakpoint
CREATE FUNCTION auth_consume_email_token(p_hash text, p_purpose text, p_now timestamptz)
RETURNS TABLE(user_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE auth_email_tokens t SET consumed_at = p_now
  FROM users u, tenants n
  WHERE t.token_hash = p_hash AND t.purpose = p_purpose
    AND t.consumed_at IS NULL AND t.expires_at > p_now
    AND t.tenant_id = app_tenant_id() AND app_is_system()
    AND u.id = t.user_id AND u.tenant_id = t.tenant_id AND u.disabled_at IS NULL
    AND n.id = t.tenant_id AND n.archived_at IS NULL
  RETURNING t.user_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_find_email_token(text, text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_consume_email_token(text, text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_find_email_token(text, text, timestamptz) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_consume_email_token(text, text, timestamptz) TO app_user;
