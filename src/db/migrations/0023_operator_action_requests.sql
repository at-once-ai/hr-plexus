CREATE TABLE operator_action_requests (
  actor_id uuid NOT NULL REFERENCES operator_users(id),
  request_key uuid NOT NULL,
  tenant_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN (
    'operator.subscription.start',
    'operator.subscription.end_change',
    'operator.subscription.cancel',
    'operator.tenant.name_change',
    'operator.credit.correct',
    'operator.tenant.archive',
    'operator.tenant.first_admin_password_reset'
  )),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (actor_id, request_key)
);
--> statement-breakpoint
REVOKE ALL ON operator_action_requests FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON operator_action_requests TO operator_auth;
--> statement-breakpoint
CREATE INDEX operator_action_requests_created ON operator_action_requests(created_at);
