-- 2-3c-1 지원자 목록·지원서 보기·단계 이동(PRD 5.2, v1.30.105 G1~G12, B3~B5).
-- 제출하면 바로 접수한다. status의 'unconfirmed'는 이제 제출을 마치지 못한 작성 중 지원서를 뜻하고,
-- 메일 확인은 email_confirmed_at에 따로 남긴다. expires_at은 작성 중에는 지울 때, 접수 뒤에는 확인 링크가 끝나는 때다.
-- 접수한 지원서는 그 공고의 조직을 맡은 HR만 읽는다. 단계는 이력을 넣을 때만 바뀌어 둘이 어긋나지 않는다.
ALTER TABLE ats_applications
  ADD COLUMN stage text NOT NULL DEFAULT 'new'
    CHECK (stage IN ('new', 'document', 'interview', 'final', 'passed', 'rejected')),
  ADD COLUMN stage_version integer NOT NULL DEFAULT 0 CHECK (stage_version >= 0),
  ADD COLUMN first_viewed_at timestamptz,
  ADD COLUMN decided_at timestamptz,
  ADD COLUMN email_confirmed_at timestamptz,
  ALTER COLUMN expires_at SET DEFAULT now() + interval '1 day',
  ADD CONSTRAINT ats_applications_email_confirmed CHECK (email_confirmed_at IS NULL OR status = 'received'),
  ADD CONSTRAINT ats_applications_decided CHECK ((stage IN ('passed', 'rejected')) = (decided_at IS NOT NULL)),
  ADD CONSTRAINT ats_applications_stage_received CHECK (status = 'received' OR (stage = 'new' AND first_viewed_at IS NULL));
--> statement-breakpoint
CREATE TABLE ats_application_events (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  application_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  from_stage text NOT NULL,
  to_stage text NOT NULL,
  -- 이유에는 지원자 이야기가 들어갈 수 있어 암호화한 값만 둔다.
  reason jsonb CHECK (jsonb_typeof(reason) = 'object' AND pg_column_size(reason) <= 10000),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, application_id, version),
  FOREIGN KEY (tenant_id, application_id) REFERENCES ats_applications(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 지원서를 볼 수 있는 공고. 로그인한 HR만 해당하고 경영진과 시스템 처리는 포함하지 않는다(G1).
CREATE FUNCTION app_ats_review_postings() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN public.app_is_system() IS NOT TRUE AND public.app_user_id() IS NOT NULL
      AND public.app_ats_actor() THEN
    ARRAY(
      SELECT p.id FROM public.ats_postings p, (SELECT public.app_ats_write_orgs() AS ids) o
      WHERE p.tenant_id = public.app_tenant_id() AND (o.ids IS NULL OR p.org_id = ANY (o.ids)))
    ELSE ARRAY[]::uuid[] END
$$;
--> statement-breakpoint
-- 공고마다 접수, 읽지 않음 인원수(G3). 경영진도 인원수는 본다.
DROP FUNCTION app_ats_received_counts();
--> statement-breakpoint
CREATE FUNCTION app_ats_applicant_counts() RETURNS TABLE (posting_id uuid, received integer, unread integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p.id,
    count(*)::integer,
    (count(*) FILTER (WHERE a.first_viewed_at IS NULL))::integer
  FROM public.ats_postings p
  JOIN public.ats_applications a ON a.tenant_id = p.tenant_id AND a.posting_id = p.id AND a.status = 'received'
  WHERE p.tenant_id = public.app_tenant_id() AND public.app_ats_actor()
    AND (public.app_has_role('executive') OR public.app_ats_write_orgs() IS NULL
      OR p.org_id = ANY (public.app_ats_write_orgs()))
  GROUP BY p.id
$$;
--> statement-breakpoint
-- HR이 처음 연 때를 남긴다.
CREATE FUNCTION app_ats_mark_viewed(p_application uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  UPDATE public.ats_applications SET first_viewed_at = now()
  WHERE tenant_id = public.app_tenant_id() AND id = p_application AND status = 'received'
    AND first_viewed_at IS NULL AND posting_id = ANY (public.app_ats_review_postings())
$$;
--> statement-breakpoint
-- 접수 처리는 접수 전 내용과 확인 메일만, HR은 단계와 읽은 때만 바꾼다.
CREATE OR REPLACE FUNCTION check_ats_application() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  p public.ats_postings;
  v_review text[] := ARRAY['stage', 'stage_version', 'first_viewed_at', 'decided_at'];
  v_mail text[] := ARRAY['link_hash', 'mails', 'expires_at'];
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() THEN
    RAISE EXCEPTION '지원서를 처리할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF public.app_ats_intake() IS NOT TRUE THEN
    IF TG_OP <> 'UPDATE' OR OLD.status <> 'received'
      OR (OLD.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE
      OR to_jsonb(NEW) - v_review IS DISTINCT FROM to_jsonb(OLD) - v_review THEN
      RAISE EXCEPTION '지원서를 처리할 권한이 없습니다.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'received' THEN
    -- 접수한 뒤에는 링크가 유효할 때 이메일을 확인하거나, 확인 전에 메일을 다시 보내는 것만 된다(B4).
    IF OLD.email_confirmed_at IS NOT NULL
      OR NOT (
        (NEW.email_confirmed_at IS NOT NULL AND OLD.link_hash IS NOT NULL AND OLD.expires_at >= clock_timestamp()
          AND to_jsonb(NEW) - 'email_confirmed_at' = to_jsonb(OLD) - 'email_confirmed_at')
        OR (NEW.email_confirmed_at IS NULL AND NEW.link_hash IS NOT NULL AND NEW.mails = OLD.mails + 1
          AND to_jsonb(NEW) - v_mail = to_jsonb(OLD) - v_mail)) THEN
      RAISE EXCEPTION '접수한 지원서는 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.expires_at < clock_timestamp()
      OR (NEW.id, NEW.tenant_id, NEW.posting_id, NEW.ticket_hash, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.posting_id, OLD.ticket_hash, OLD.created_at) THEN
      RAISE EXCEPTION '시간이 지난 지원서는 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status <> 'unconfirmed' THEN
    RAISE EXCEPTION '지원서는 작성 중 상태로만 만들 수 있습니다.' USING ERRCODE = '23514';
  END IF;
  IF NEW.stage <> 'new' OR NEW.stage_version <> 0 OR NEW.first_viewed_at IS NOT NULL
    OR NEW.email_confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION '접수하면서 단계나 이메일 확인을 정할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  -- 공고가 같은 때 마감되거나 종료되지 않게 잡아 둔다.
  SELECT * INTO p FROM public.ats_postings x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.posting_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION '공고가 없습니다.' USING ERRCODE = '23514'; END IF;
  IF NEW.status = 'received' THEN
    -- 마감 직전에 쓰기 시작한 지원서는 첨부를 올리는 사이 마감돼도 낼 수 있다.
    IF p.status NOT IN ('published', 'closed') OR NEW.link_hash IS NULL
      OR (NEW.sealed, NEW.email_key, NEW.phone_key, NEW.posting_version)
        IS DISTINCT FROM (OLD.sealed, OLD.email_key, OLD.phone_key, OLD.posting_version) THEN
      RAISE EXCEPTION '지금은 접수를 마칠 수 없습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.received_at := now();
  ELSIF TG_OP = 'INSERT' OR NEW.sealed IS DISTINCT FROM OLD.sealed THEN
    IF p.status <> 'published' OR p.closes_on < public.app_today() OR NEW.posting_version <> p.version THEN
      RAISE EXCEPTION '접수 중인 공고가 아니거나 공고가 바뀌었습니다.' USING ERRCODE = '40001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 단계 이력을 넣으면 지원서의 단계가 함께 바뀐다(G7~G10).
CREATE FUNCTION apply_ats_application_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  a public.ats_applications;
  v_order text[] := ARRAY['new', 'document', 'interview', 'final'];
  v_back boolean;
BEGIN
  SELECT * INTO a FROM public.ats_applications x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.application_id FOR UPDATE;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR a.id IS NULL OR a.status <> 'received'
    OR (a.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '지원자의 단계를 바꿀 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF NEW.version IS DISTINCT FROM a.stage_version + 1 THEN
    RAISE EXCEPTION '그사이 단계가 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  v_back := a.stage IN ('passed', 'rejected')
    OR coalesce(array_position(v_order, NEW.to_stage) < array_position(v_order, a.stage), false);
  IF NEW.to_stage = a.stage
    OR NEW.to_stage NOT IN ('new', 'document', 'interview', 'final', 'passed', 'rejected')
    OR (NEW.to_stage = 'passed' AND a.stage <> 'final')
    OR (v_back AND NEW.reason IS NULL) THEN
    RAISE EXCEPTION '옮길 수 없는 단계입니다.' USING ERRCODE = '23514';
  END IF;
  NEW.from_stage := a.stage;
  NEW.created_by := public.app_user_id();
  NEW.created_at := now();
  UPDATE public.ats_applications SET stage = NEW.to_stage, stage_version = NEW.version,
    decided_at = CASE WHEN NEW.to_stage IN ('passed', 'rejected') THEN now() END
    WHERE tenant_id = NEW.tenant_id AND id = NEW.application_id;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_application_events_apply
  BEFORE INSERT ON ats_application_events
  FOR EACH ROW EXECUTE FUNCTION apply_ats_application_event();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_ats_review_postings(), app_ats_applicant_counts(), app_ats_mark_viewed(uuid),
  apply_ats_application_event() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_review_postings(), app_ats_applicant_counts(), app_ats_mark_viewed(uuid) TO app_user;
--> statement-breakpoint
DROP POLICY actor_required ON ats_applications;
--> statement-breakpoint
CREATE POLICY actor_required ON ats_applications AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_intake())
    OR (status = 'received' AND posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])))
  WITH CHECK ((SELECT public.app_ats_intake()));
--> statement-breakpoint
DROP POLICY actor_required ON ats_application_files;
--> statement-breakpoint
CREATE POLICY actor_required ON ats_application_files AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_intake())
    OR EXISTS (SELECT 1 FROM public.ats_applications a WHERE a.id = application_id AND a.status = 'received'))
  WITH CHECK ((SELECT public.app_ats_intake()));
--> statement-breakpoint
DROP POLICY actor_required ON ats_application_pages;
--> statement-breakpoint
CREATE POLICY actor_required ON ats_application_pages AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_intake())
    OR EXISTS (SELECT 1 FROM public.ats_applications a WHERE a.id = application_id AND a.status = 'received'))
  WITH CHECK ((SELECT public.app_ats_intake()));
--> statement-breakpoint
GRANT UPDATE (email_confirmed_at) ON ats_applications TO app_user;
--> statement-breakpoint
REVOKE ALL ON ats_application_events FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_application_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_application_events TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_application_events AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_actor_ok())
    AND EXISTS (SELECT 1 FROM public.ats_applications a WHERE a.id = application_id AND a.status = 'received'))
  WITH CHECK ((SELECT public.app_actor_ok())
    AND EXISTS (SELECT 1 FROM public.ats_applications a WHERE a.id = application_id AND a.status = 'received'));
--> statement-breakpoint
GRANT SELECT, INSERT ON ats_application_events TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_application_events TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_application_events FOR SELECT TO operator_archive_check_owner USING (true);
