-- 2-3b 채용 페이지와 지원 접수(PRD 5.2, v1.30.100 B1~B12).
-- 지원서는 로그인하지 않은 접수 처리(시스템 문맥, 사용자 없음)만 읽고 쓴다. HR은 인원수만 함수로 본다.
-- 이름·연락처·답변·첨부는 앱이 암호화한 값만 저장한다.
ALTER TABLE ats_settings
  ADD COLUMN career_slug text UNIQUE CHECK (career_slug ~ '^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$'),
  ADD COLUMN career_open boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT ats_settings_career CHECK (NOT career_open OR career_slug IS NOT NULL);
--> statement-breakpoint
GRANT UPDATE (career_slug, career_open) ON ats_settings TO app_user;
--> statement-breakpoint
-- 회사 내부 규칙에 맞춰 3년까지 보관할 수 있게 한다(PRD v1.30.102).
ALTER TABLE ats_settings DROP CONSTRAINT ats_settings_retention_days_check,
  ADD CONSTRAINT ats_settings_retention_days_check CHECK (retention_days BETWEEN 14 AND 1095);
--> statement-breakpoint
ALTER TABLE ats_postings DROP CONSTRAINT ats_postings_retention_days_check,
  ADD CONSTRAINT ats_postings_retention_days_check CHECK (retention_days BETWEEN 14 AND 1095);
--> statement-breakpoint
CREATE TABLE ats_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  posting_version integer NOT NULL CHECK (posting_version >= 1),
  status text NOT NULL DEFAULT 'unconfirmed' CHECK (status IN ('unconfirmed', 'received')),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND pg_column_size(sealed) <= 400000),
  -- 중복 지원 확인용. 원문 대신 비밀 키로 만든 값만 둔다.
  email_key text NOT NULL CHECK (email_key ~ '^[0-9a-f]{64}$'),
  phone_key text NOT NULL CHECK (phone_key ~ '^[0-9a-f]{64}$'),
  notice_version text NOT NULL CHECK (char_length(notice_version) BETWEEN 1 AND 40),
  consented_at timestamptz NOT NULL DEFAULT now(),
  ticket_hash text NOT NULL UNIQUE CHECK (ticket_hash ~ '^[0-9a-f]{64}$'),
  link_hash text UNIQUE CHECK (link_hash ~ '^[0-9a-f]{64}$'),
  mails integer NOT NULL DEFAULT 0 CHECK (mails BETWEEN 0 AND 3),
  uploads integer NOT NULL DEFAULT 0 CHECK (uploads BETWEEN 0 AND 12),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  received_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id),
  CHECK ((status = 'received') = (received_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX ats_applications_posting ON ats_applications(tenant_id, posting_id, status);
--> statement-breakpoint
CREATE INDEX ats_applications_expiry ON ats_applications(expires_at) WHERE status = 'unconfirmed';
--> statement-breakpoint
CREATE TABLE ats_application_files (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  application_id uuid NOT NULL,
  file_no integer NOT NULL CHECK (file_no BETWEEN 1 AND 3),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND pg_column_size(sealed) <= 40000),
  page_count integer NOT NULL CHECK (page_count BETWEEN 1 AND 30),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, application_id, file_no),
  FOREIGN KEY (tenant_id, application_id) REFERENCES ats_applications(tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE ats_application_pages (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  application_id uuid NOT NULL,
  file_no integer NOT NULL,
  page integer NOT NULL CHECK (page BETWEEN 1 AND 30),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND pg_column_size(sealed) <= 6000000),
  PRIMARY KEY (tenant_id, application_id, file_no, page),
  FOREIGN KEY (tenant_id, application_id, file_no)
    REFERENCES ats_application_files(tenant_id, application_id, file_no) ON DELETE CASCADE
);
--> statement-breakpoint
-- 접속 주소와 이메일은 원문 대신 비밀 키로 만든 값만 쓴다.
CREATE TABLE ats_rate_limits (
  key text PRIMARY KEY,
  count integer NOT NULL,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
-- 로그인하지 않은 접수 처리
CREATE FUNCTION app_ats_intake() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system() AND public.app_user_id() IS NULL
    AND public.app_module_subscribed('ats', public.app_today())
$$;
--> statement-breakpoint
-- 열려 있는 채용 페이지의 회사. 로그인 전이라 회사 문맥 없이 부른다.
CREATE FUNCTION app_career_tenant(p_slug text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT s.tenant_id FROM public.ats_settings s JOIN public.tenants t ON t.id = s.tenant_id
  WHERE s.career_slug = p_slug AND s.career_open AND t.archived_at IS NULL
$$;
--> statement-breakpoint
-- 접수 횟수를 세고 한도 안이면 true(B8).
CREATE FUNCTION app_career_rate(p_tenant uuid, p_ip text, p_email text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  n timestamptz := clock_timestamp();
  hour text := floor(extract(epoch FROM n) / 3600)::text;
  day text := floor(extract(epoch FROM n) / 86400)::text;
  keys text[];
  limits integer[] := ARRAY[10, 30, 500, 5];
  c integer;
  ok boolean := true;
BEGIN
  IF p_tenant IS NULL OR p_ip !~ '^[0-9a-f]{64}$' OR p_email !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ats.career.rate', 0));
  DELETE FROM public.ats_rate_limits WHERE expires_at < n;
  keys := ARRAY['ip-hour:' || p_ip || ':' || hour, 'ip-day:' || p_ip || ':' || day,
    'tenant-day:' || p_tenant::text || ':' || day, 'email-day:' || p_email || ':' || day];
  FOR i IN 1..4 LOOP
    INSERT INTO public.ats_rate_limits AS r (key, count, expires_at) VALUES (keys[i], 1, n + interval '25 hours')
      ON CONFLICT (key) DO UPDATE SET count = least(r.count + 1, 1000000) RETURNING r.count INTO c;
    IF c > limits[i] THEN ok := false; END IF;
    -- 이미 막힌 요청이 회사 전체나 남의 이메일 한도를 채우지 못하게 한다.
    EXIT WHEN NOT ok;
  END LOOP;
  RETURN ok;
END
$$;
--> statement-breakpoint
-- 첨부는 바꾸는 데 시간이 걸리므로 접속 주소마다 따로 센다(1시간 40개).
CREATE FUNCTION app_career_file_rate(p_ip text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  n timestamptz := clock_timestamp();
  c integer;
BEGIN
  IF p_ip IS NULL OR p_ip !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  INSERT INTO public.ats_rate_limits AS r (key, count, expires_at)
    VALUES ('file-hour:' || p_ip || ':' || floor(extract(epoch FROM n) / 3600)::text, 1, n + interval '25 hours')
    ON CONFLICT (key) DO UPDATE SET count = least(r.count + 1, 1000000) RETURNING r.count INTO c;
  RETURN c <= 40;
END
$$;
--> statement-breakpoint
-- 한 번 연 주소는 그 회사만 다시 쓸 수 있다. 옛 주소로 온 지원자가 다른 회사에 지원하지 않게 한다(B1).
CREATE TABLE ats_career_slugs (
  slug text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  opened_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE FUNCTION keep_ats_career_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.career_open THEN
    INSERT INTO public.ats_career_slugs (slug, tenant_id) VALUES (NEW.career_slug, NEW.tenant_id)
      ON CONFLICT (slug) DO NOTHING;
    -- 주소를 끝없이 차지하지 못하게 한다.
    IF (SELECT count(*) FROM public.ats_career_slugs s WHERE s.tenant_id = NEW.tenant_id) > 10 THEN
      RAISE EXCEPTION '채용 페이지 주소는 회사마다 10개까지 쓸 수 있습니다.' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ats_career_slugs s
    WHERE s.slug = NEW.career_slug AND s.tenant_id <> NEW.tenant_id) THEN
    RAISE EXCEPTION '다른 회사가 쓴 주소입니다.' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_settings_career_slug
  AFTER INSERT OR UPDATE OF career_slug, career_open ON ats_settings
  FOR EACH ROW EXECUTE FUNCTION keep_ats_career_slug();
--> statement-breakpoint
-- 지원자가 메일 확인을 마치지 않고 7일이 지난 지원서를 첨부까지 지운다(B5). 매일 처리에서 부른다.
CREATE FUNCTION app_ats_purge_unconfirmed() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE n integer;
BEGIN
  -- 한 번에 50건씩, 처리 중인 지원서는 건너뛴다.
  DELETE FROM public.ats_applications WHERE id IN (
    SELECT a.id FROM public.ats_applications a
    WHERE a.status = 'unconfirmed' AND a.expires_at < clock_timestamp()
    ORDER BY a.expires_at LIMIT 50 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM public.ats_rate_limits WHERE expires_at < clock_timestamp();
  RETURN n;
END
$$;
--> statement-breakpoint
-- 볼 수 있는 공고의 접수 인원수(B10). 경영진도 인원수는 본다(R2).
CREATE FUNCTION app_ats_received_counts() RETURNS TABLE (posting_id uuid, received integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p.id, count(*)::integer
  FROM public.ats_postings p
  JOIN public.ats_applications a ON a.tenant_id = p.tenant_id AND a.posting_id = p.id AND a.status = 'received'
  WHERE p.tenant_id = public.app_tenant_id() AND public.app_ats_actor()
    AND (public.app_has_role('executive') OR public.app_ats_write_orgs() IS NULL
      OR p.org_id = ANY (public.app_ats_write_orgs()))
  GROUP BY p.id
$$;
--> statement-breakpoint
-- 접수할 수 있는 공고인지, 한 번 접수한 지원서가 바뀌지 않는지 DB에서도 지킨다.
CREATE FUNCTION check_ats_application() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE p public.ats_postings;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR public.app_ats_intake() IS NOT TRUE THEN
    RAISE EXCEPTION '지원서를 처리할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'unconfirmed' OR OLD.expires_at < clock_timestamp()
      OR (NEW.id, NEW.tenant_id, NEW.posting_id, NEW.ticket_hash, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.posting_id, OLD.ticket_hash, OLD.created_at) THEN
      RAISE EXCEPTION '접수했거나 시간이 지난 지원서는 바꿀 수 없습니다.' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status <> 'unconfirmed' THEN
    RAISE EXCEPTION '지원서는 확인 전 상태로만 만들 수 있습니다.' USING ERRCODE = '23514';
  END IF;
  -- 공고가 같은 때 마감되거나 종료되지 않게 잡아 둔다.
  SELECT * INTO p FROM public.ats_postings x
    WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.posting_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION '공고가 없습니다.' USING ERRCODE = '23514'; END IF;
  IF NEW.status = 'received' THEN
    -- 마감 전에 낸 지원서는 마감 뒤에도 링크가 유효한 동안 확인할 수 있다(B4).
    IF p.status NOT IN ('published', 'closed') OR OLD.link_hash IS NULL
      OR (NEW.sealed, NEW.email_key, NEW.phone_key, NEW.posting_version, NEW.link_hash)
        IS DISTINCT FROM (OLD.sealed, OLD.email_key, OLD.phone_key, OLD.posting_version, OLD.link_hash) THEN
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
CREATE TRIGGER ats_applications_check
  BEFORE INSERT OR UPDATE ON ats_applications
  FOR EACH ROW EXECUTE FUNCTION check_ats_application();
--> statement-breakpoint
-- 첨부는 확인 전 지원서에만 더한다.
CREATE FUNCTION check_ats_application_file() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR public.app_ats_intake() IS NOT TRUE THEN
    RAISE EXCEPTION '지원서를 처리할 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.ats_applications a
    WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id
      AND a.status = 'unconfirmed' AND a.expires_at >= clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '접수했거나 시간이 지난 지원서에는 첨부할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_application_files_check
  BEFORE INSERT ON ats_application_files
  FOR EACH ROW EXECUTE FUNCTION check_ats_application_file();
--> statement-breakpoint
CREATE TRIGGER ats_application_pages_check
  BEFORE INSERT ON ats_application_pages
  FOR EACH ROW EXECUTE FUNCTION check_ats_application_file();
--> statement-breakpoint
-- 결과를 알리지 않은 지원자가 있으면 공고를 종료할 수 없다(R11). 통보 기능(2-3d) 전에는 접수자가 있으면 막는다.
CREATE FUNCTION check_ats_posting_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.tenant_id = NEW.tenant_id AND a.posting_id = NEW.id AND a.status = 'received') THEN
    RAISE EXCEPTION '결과를 알리지 않은 지원자가 있습니다.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_postings_end
  BEFORE UPDATE ON ats_postings
  FOR EACH ROW WHEN (NEW.status = 'ended' AND OLD.status <> 'ended')
  EXECUTE FUNCTION check_ats_posting_end();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_ats_intake(), app_career_tenant(text), app_career_rate(uuid, text, text),
  app_career_file_rate(text), keep_ats_career_slug(), app_ats_purge_unconfirmed(), app_ats_received_counts(), check_ats_application(),
  check_ats_application_file(), check_ats_posting_end() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_intake(), app_ats_received_counts() TO app_user;
--> statement-breakpoint
REVOKE ALL ON ats_applications, ats_application_files, ats_application_pages, ats_rate_limits, ats_career_slugs FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_applications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_application_files ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_application_pages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_rate_limits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_career_slugs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_career_slugs TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_career_slugs AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_actor_ok())) WITH CHECK ((SELECT public.app_actor_ok()));
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_career_slugs FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_applications TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_application_files TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_application_pages TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_applications AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_intake())) WITH CHECK ((SELECT public.app_ats_intake()));
--> statement-breakpoint
CREATE POLICY actor_required ON ats_application_files AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_intake())) WITH CHECK ((SELECT public.app_ats_intake()));
--> statement-breakpoint
CREATE POLICY actor_required ON ats_application_pages AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_intake())) WITH CHECK ((SELECT public.app_ats_intake()));
--> statement-breakpoint
GRANT SELECT, INSERT ON ats_applications, ats_application_files, ats_application_pages TO app_user;
--> statement-breakpoint
GRANT UPDATE (posting_version, status, sealed, email_key, phone_key, notice_version, consented_at,
  link_hash, mails, uploads, expires_at) ON ats_applications TO app_user;
--> statement-breakpoint
-- 다시 낼 때 앞 첨부를 바꾼다. 지원서 자체는 정리 함수만 지운다.
GRANT DELETE ON ats_application_files TO app_user;
--> statement-breakpoint
CREATE POLICY unconfirmed_only ON ats_application_files AS RESTRICTIVE FOR DELETE TO app_user
  USING (EXISTS (SELECT 1 FROM public.ats_applications a
    WHERE a.id = application_id AND a.status = 'unconfirmed'));
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_applications, ats_application_files, ats_application_pages, ats_career_slugs TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_applications FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_application_files FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_application_pages FOR SELECT TO operator_archive_check_owner USING (true);
