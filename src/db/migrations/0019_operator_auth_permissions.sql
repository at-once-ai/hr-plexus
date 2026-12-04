-- Custom SQL migration file, put your code below! --
-- 전역 보안 표에는 고객사용 기본 권한을 물려주지 않는다(PRD14.11).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'operator_auth') THEN
    CREATE ROLE operator_auth NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO operator_auth;
--> statement-breakpoint
REVOKE ALL ON operator_users, operator_sessions, operator_recovery_codes, operator_rate_limits, operator_audit FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON operator_users, operator_sessions, operator_recovery_codes, operator_rate_limits TO operator_auth;
--> statement-breakpoint
GRANT SELECT, INSERT ON operator_audit TO operator_auth;
--> statement-breakpoint
CREATE FUNCTION operator_audit_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'operator audit is append only';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_audit_immutable() FROM PUBLIC, app_user;
--> statement-breakpoint
CREATE TRIGGER operator_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON operator_audit
FOR EACH STATEMENT EXECUTE FUNCTION operator_audit_immutable();
--> statement-breakpoint
CREATE INDEX operator_sessions_user ON operator_sessions(user_id);
--> statement-breakpoint
CREATE INDEX operator_recovery_user ON operator_recovery_codes(user_id);
--> statement-breakpoint
CREATE INDEX operator_rate_expiry ON operator_rate_limits(expires_at);
--> statement-breakpoint
CREATE INDEX operator_audit_time ON operator_audit(created_at, id);
--> statement-breakpoint
ALTER TABLE operator_users ADD CONSTRAINT operator_users_bounds CHECK (
  char_length(email) BETWEEN 3 AND 254 AND email = lower(btrim(email))
  AND char_length(password_hash) = 60 AND password_hash LIKE '$2%'
  AND must_change_password IN (0, 1) AND generation > 0 AND failures BETWEEN 0 AND 4
  AND (last_counter IS NULL OR last_counter >= 0)
);
--> statement-breakpoint
ALTER TABLE operator_sessions ADD CONSTRAINT operator_sessions_bounds CHECK (
  token_hash ~ '^[0-9a-f]{64}$' AND kind IN ('login', 'enroll', 'session')
  AND generation > 0 AND failures BETWEEN 0 AND 4
  AND expires_at > created_at AND last_seen_at >= created_at
  AND (kind = 'enroll' OR pending_secret IS NULL)
  AND (kind = 'session' OR reauthenticated_at IS NULL)
);
--> statement-breakpoint
ALTER TABLE operator_recovery_codes ADD CONSTRAINT operator_recovery_bounds CHECK (hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE operator_rate_limits ADD CONSTRAINT operator_rate_bounds CHECK (attempts BETWEEN 1 AND 21 AND key ~ '^[0-9a-f]{64}:[0-9]+$');
