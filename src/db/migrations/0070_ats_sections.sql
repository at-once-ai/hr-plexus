-- 2-3h-5 공고에 넣고 빼는 칸, 복지, 사진(PRD 5.2 v1.30.118, K1~K5).
-- 회사 소개와 복지 목록은 ats_brand에 두고 게시할 때 공고에 옮겨 적는다. 부서 소개와 근무환경 글은 공고마다 적는다.
ALTER TABLE ats_brand
  ADD COLUMN intro text NOT NULL DEFAULT '' CHECK (char_length(intro) <= 1000),
  ADD COLUMN benefits jsonb NOT NULL DEFAULT '[]' CHECK (CASE WHEN jsonb_typeof(benefits) = 'array'
    THEN jsonb_array_length(benefits) <= 37 AND char_length(benefits::text) <= 12000 ELSE false END);
--> statement-breakpoint
-- sections: 지원자에게 보일 칸. 켜 두어도 내용이 없으면 화면에 나오지 않는다.
ALTER TABLE ats_postings
  ADD COLUMN sections text[] NOT NULL DEFAULT '{company,team,benefits,space}'
    CHECK (sections <@ ARRAY['company', 'team', 'benefits', 'space'] AND cardinality(sections) <= 4
      AND array_position(sections, NULL) IS NULL),
  ADD COLUMN team_intro text NOT NULL DEFAULT '' CHECK (char_length(team_intro) <= 1000),
  ADD COLUMN space_intro text NOT NULL DEFAULT '' CHECK (char_length(space_intro) <= 1000),
  ADD COLUMN company_intro text NOT NULL DEFAULT '' CHECK (char_length(company_intro) <= 1000),
  ADD COLUMN benefits jsonb NOT NULL DEFAULT '[]' CHECK (CASE WHEN jsonb_typeof(benefits) = 'array'
    THEN jsonb_array_length(benefits) <= 37 AND char_length(benefits::text) <= 12000 ELSE false END);
--> statement-breakpoint
-- 2-3h-4의 "일하는 환경"은 직접 추가한 복지로 옮긴다(K2). 버전과 이력은 그대로 둔다.
ALTER TABLE ats_brand DISABLE TRIGGER USER;
--> statement-breakpoint
ALTER TABLE ats_postings DISABLE TRIGGER USER;
--> statement-breakpoint
UPDATE ats_brand SET benefits = coalesce((
  SELECT jsonb_agg(jsonb_build_object('icon', 'custom', 'name', x.name, 'detail', '') ORDER BY x.no)
  FROM unnest(workplace) WITH ORDINALITY AS x(name, no)), '[]') WHERE cardinality(workplace) > 0;
--> statement-breakpoint
UPDATE ats_postings SET benefits = coalesce((
  SELECT jsonb_agg(jsonb_build_object('icon', 'custom', 'name', x.name, 'detail', '') ORDER BY x.no)
  FROM unnest(workplace) WITH ORDINALITY AS x(name, no)), '[]') WHERE cardinality(workplace) > 0;
--> statement-breakpoint
ALTER TABLE ats_brand ENABLE TRIGGER USER;
--> statement-breakpoint
ALTER TABLE ats_postings ENABLE TRIGGER USER;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION check_ats_posting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_orgs uuid[] := public.app_ats_write_orgs();
  v_changed boolean;
BEGIN
  -- RLS보다 먼저 실행된다. 권한 밖 조직의 자료가 오류로 드러나지 않게 권한부터 본다.
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id()
    OR public.app_ats_actor() IS NOT TRUE
    OR (v_orgs IS NULL OR NEW.org_id = ANY (v_orgs)) IS NOT TRUE
    OR (TG_OP = 'UPDATE' AND (v_orgs IS NULL OR OLD.org_id = ANY (v_orgs)) IS NOT TRUE) THEN
    RAISE EXCEPTION '이 조직의 채용 공고를 바꿀 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF NEW.job_code_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.codes c
    WHERE c.id = NEW.job_code_id AND c.tenant_id = NEW.tenant_id AND c.kind = 'job'
  ) THEN
    RAISE EXCEPTION '채용 공고는 Core HR 직무 코드(kind=job)만 참조할 수 있습니다.' USING ERRCODE = '23514';
  END IF;
  IF NEW.headcount_plan_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.hris_headcount_plans p
    WHERE p.id = NEW.headcount_plan_id AND p.tenant_id = NEW.tenant_id AND p.org_id = NEW.org_id
      AND (p.job_code_id IS NULL OR p.job_code_id = NEW.job_code_id)
  ) THEN
    RAISE EXCEPTION '정원 계획과 공고의 조직·직무가 다릅니다.' USING ERRCODE = '23514';
  END IF;

  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.version <> 1 THEN
      RAISE EXCEPTION '채용 공고는 작성 중 상태로만 만들 수 있습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.created_by := public.app_user_id();
    NEW.created_at := now();
    NEW.retention_days := NULL;
    NEW.company_intro := '';
    NEW.benefits := '[]';
    NEW.change_reason := NULL;
    NEW.published_at := NULL;
    NEW.closed_at := NULL;
    NEW.ended_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION '그사이 공고가 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  -- 회사 소개와 복지는 회사 공통에서만 온다(K1). 작성 중에는 비워 두고, 게시한 뒤에는 그대로 두거나 지금 설정으로만 바꾼다.
  IF OLD.status = 'draft' THEN
    NEW.company_intro := OLD.company_intro;
    NEW.benefits := OLD.benefits;
  ELSIF (NEW.company_intro, NEW.benefits) IS DISTINCT FROM (OLD.company_intro, OLD.benefits)
    AND NOT EXISTS (SELECT 1 FROM public.ats_brand b WHERE b.tenant_id = NEW.tenant_id
      AND b.intro = NEW.company_intro AND b.benefits = NEW.benefits) THEN
    RAISE EXCEPTION '회사 소개와 복지는 채용 설정의 내용만 가져올 수 있습니다.' USING ERRCODE = '23514';
  END IF;
  v_changed := (NEW.title, NEW.employment_type, NEW.headcount, NEW.work_location, NEW.summary,
      NEW.responsibilities, NEW.requirements, NEW.preferred, NEW.conditions, NEW.process,
      NEW.closes_on, NEW.form, NEW.tagline, NEW.sections, NEW.team_intro, NEW.space_intro,
      NEW.company_intro, NEW.benefits)
    IS DISTINCT FROM (OLD.title, OLD.employment_type, OLD.headcount, OLD.work_location, OLD.summary,
      OLD.responsibilities, OLD.requirements, OLD.preferred, OLD.conditions, OLD.process,
      OLD.closes_on, OLD.form, OLD.tagline, OLD.sections, OLD.team_intro, OLD.space_intro,
      OLD.company_intro, OLD.benefits);
  IF OLD.status <> 'draft' AND (NEW.org_id, NEW.job_code_id, NEW.headcount_plan_id)
    IS DISTINCT FROM (OLD.org_id, OLD.job_code_id, OLD.headcount_plan_id) THEN
    RAISE EXCEPTION '게시한 공고의 조직·직무는 바꿀 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  NEW.retention_days := OLD.retention_days;
  NEW.published_at := OLD.published_at;
  NEW.closed_at := OLD.closed_at;
  NEW.ended_at := OLD.ended_at;

  IF NEW.status = OLD.status THEN
    IF OLD.status = 'draft' THEN
      NEW.change_reason := NULL;
    ELSIF OLD.status <> 'published' THEN
      RAISE EXCEPTION '마감하거나 종료한 공고는 고칠 수 없습니다.' USING ERRCODE = '23514';
    ELSIF NOT v_changed OR NEW.change_reason IS NULL THEN
      RAISE EXCEPTION '게시한 공고를 고치려면 바뀐 내용과 사유가 필요합니다.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF v_changed OR (OLD.status, NEW.status) NOT IN
    (('draft', 'published'), ('published', 'closed'), ('closed', 'ended')) THEN
    RAISE EXCEPTION '채용 공고 상태를 이 순서로 바꿀 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  NEW.change_reason := NULL;
  IF NEW.status = 'published' THEN
    NEW.published_at := now();
    -- 지원자에게 알리는 기간이므로 게시할 때 정한 값을 끝까지 쓴다.
    NEW.retention_days := coalesce(
      (SELECT s.retention_days FROM public.ats_settings s WHERE s.tenant_id = NEW.tenant_id), 90);
    -- 지원자가 보고 지원한 내용이 바뀌지 않게 게시할 때의 회사 소개와 복지를 고정한다(K1).
    NEW.company_intro := coalesce(
      (SELECT b.intro FROM public.ats_brand b WHERE b.tenant_id = NEW.tenant_id), '');
    NEW.benefits := coalesce(
      (SELECT b.benefits FROM public.ats_brand b WHERE b.tenant_id = NEW.tenant_id), '[]');
  ELSIF NEW.status = 'closed' THEN
    NEW.closed_at := now();
  ELSE
    NEW.ended_at := now();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION record_ats_posting_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.ats_posting_revisions (tenant_id, posting_id, version, kind, reason, content, created_by)
  VALUES (NEW.tenant_id, NEW.id, NEW.version,
    CASE WHEN NEW.status = OLD.status THEN 'edit'
      WHEN NEW.status = 'published' THEN 'publish'
      WHEN NEW.status = 'closed' THEN 'close' ELSE 'end' END,
    NEW.change_reason,
    jsonb_build_object('title', NEW.title, 'employmentType', NEW.employment_type,
      'headcount', NEW.headcount, 'workLocation', NEW.work_location, 'summary', NEW.summary,
      'responsibilities', to_jsonb(NEW.responsibilities), 'requirements', to_jsonb(NEW.requirements),
      'preferred', to_jsonb(NEW.preferred), 'conditions', NEW.conditions, 'process', NEW.process,
      'closesOn', NEW.closes_on, 'form', NEW.form, 'tagline', NEW.tagline,
      'sections', to_jsonb(NEW.sections), 'teamIntro', NEW.team_intro, 'spaceIntro', NEW.space_intro,
      'companyIntro', NEW.company_intro, 'benefits', NEW.benefits),
    public.app_user_id());
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER TABLE ats_brand DROP COLUMN workplace;
--> statement-breakpoint
ALTER TABLE ats_postings DROP COLUMN workplace;
--> statement-breakpoint
GRANT UPDATE (intro, benefits) ON ats_brand TO app_user;
--> statement-breakpoint
GRANT UPDATE (sections, team_intro, space_intro, company_intro, benefits) ON ats_postings TO app_user;
--> statement-breakpoint
-- 공고 사진(K3). 그림은 서버가 새로 저장한 JPG만 들어온다. 순서와 겹친 저장은 ats_posting_looks의 version으로 함께 센다.
CREATE TABLE ats_posting_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  section text NOT NULL CHECK (section IN ('company', 'team', 'space')),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 1000),
  caption text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 100),
  image bytea NOT NULL CHECK (octet_length(image) <= 1048576 AND substring(image FROM 1 FOR 3) = '\xffd8ff'::bytea),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX ats_posting_photos_order ON ats_posting_photos(tenant_id, posting_id, position);
--> statement-breakpoint
CREATE FUNCTION check_ats_posting_photo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id()
    OR (NEW.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '이 공고의 사진을 바꿀 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ats_postings p
    WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.posting_id AND p.status IN ('draft', 'published')) THEN
    RAISE EXCEPTION '마감하거나 종료한 공고는 꾸밀 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- 꾸미기 줄을 잠가, 함께 올려도 20장을 넘지 않게 한다.
    PERFORM 1 FROM public.ats_posting_looks l
    WHERE l.tenant_id = NEW.tenant_id AND l.posting_id = NEW.posting_id FOR UPDATE;
    IF NOT FOUND OR (SELECT count(*) FROM public.ats_posting_photos x
      WHERE x.tenant_id = NEW.tenant_id AND x.posting_id = NEW.posting_id) >= 20 THEN
      RAISE EXCEPTION '사진은 공고마다 20장까지 올릴 수 있습니다.' USING ERRCODE = '23514';
    END IF;
    NEW.created_by := public.app_user_id();
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_posting_photos_check
  BEFORE INSERT OR UPDATE ON ats_posting_photos
  FOR EACH ROW EXECUTE FUNCTION check_ats_posting_photo();
--> statement-breakpoint
REVOKE ALL ON FUNCTION check_ats_posting_photo() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ats_posting_photos FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_posting_photos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_posting_photos TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_posting_photos AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor())) WITH CHECK ((SELECT public.app_ats_actor()));
--> statement-breakpoint
CREATE POLICY read_scope ON ats_posting_photos AS RESTRICTIVE FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM public.ats_postings p WHERE p.id = posting_id));
--> statement-breakpoint
CREATE POLICY write_scope ON ats_posting_photos AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
CREATE POLICY update_scope ON ats_posting_photos AS RESTRICTIVE FOR UPDATE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
CREATE POLICY delete_scope ON ats_posting_photos AS RESTRICTIVE FOR DELETE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[])
    AND EXISTS (SELECT 1 FROM public.ats_postings p
      WHERE p.id = posting_id AND p.status IN ('draft', 'published')));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE, UPDATE (position, caption) ON ats_posting_photos TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_posting_photos TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_posting_photos FOR SELECT TO operator_archive_check_owner USING (true);
