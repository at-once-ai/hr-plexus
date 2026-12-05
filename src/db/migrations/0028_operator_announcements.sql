CREATE TYPE operator_announcement_kind AS ENUM ('maintenance', 'incident');
--> statement-breakpoint
CREATE TYPE operator_announcement_status AS ENUM ('draft', 'published', 'withdrawn');
--> statement-breakpoint
CREATE TABLE operator_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind operator_announcement_kind NOT NULL,
  status operator_announcement_status NOT NULL DEFAULT 'draft',
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  maintenance_start timestamptz,
  maintenance_end timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES operator_users(id),
  created_at timestamptz NOT NULL,
  published_at timestamptz,
  withdrawn_at timestamptz,
  CHECK ((maintenance_start IS NULL AND maintenance_end IS NULL)
    OR (kind = 'maintenance' AND maintenance_start IS NOT NULL AND maintenance_end IS NOT NULL
      AND maintenance_end > maintenance_start)),
  CHECK ((status = 'draft' AND published_at IS NULL AND withdrawn_at IS NULL)
    OR (status = 'published' AND published_at IS NOT NULL AND withdrawn_at IS NULL)
    OR (status = 'withdrawn' AND published_at IS NOT NULL AND withdrawn_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX operator_announcements_status_created ON operator_announcements(status, created_at DESC, id);
--> statement-breakpoint
CREATE TABLE operator_announcement_requests (
  actor_id uuid NOT NULL REFERENCES operator_users(id),
  request_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  announcement_id uuid NOT NULL REFERENCES operator_announcements(id),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (actor_id, request_key)
);
--> statement-breakpoint
REVOKE ALL ON operator_announcements, operator_announcement_requests FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON operator_announcements TO operator_auth;
--> statement-breakpoint
GRANT UPDATE (title, body, kind, maintenance_start, maintenance_end, status, version, published_at, withdrawn_at)
  ON operator_announcements TO operator_auth;
--> statement-breakpoint
GRANT SELECT, INSERT ON operator_announcement_requests TO operator_auth;
--> statement-breakpoint
CREATE FUNCTION operator_announcement_transition_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'operator announcements cannot be deleted';
  END IF;
  IF OLD.status = 'draft' AND NEW.status IN ('draft', 'published') THEN
    IF NEW.version <> OLD.version + 1 OR NEW.id <> OLD.id
      OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'announcement version must increase';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'published' AND NEW.status = 'withdrawn'
    AND NEW.version = OLD.version + 1
    AND NEW.kind = OLD.kind AND NEW.title = OLD.title AND NEW.body = OLD.body
    AND NEW.maintenance_start IS NOT DISTINCT FROM OLD.maintenance_start
    AND NEW.maintenance_end IS NOT DISTINCT FROM OLD.maintenance_end
    AND NEW.created_by = OLD.created_by AND NEW.created_at = OLD.created_at
    AND NEW.published_at = OLD.published_at AND NEW.withdrawn_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'invalid or immutable operator announcement transition';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_announcement_transition_guard() FROM PUBLIC, app_user;
--> statement-breakpoint
CREATE TRIGGER operator_announcement_transition_guard
BEFORE UPDATE OR DELETE ON operator_announcements
FOR EACH ROW EXECUTE FUNCTION operator_announcement_transition_guard();
