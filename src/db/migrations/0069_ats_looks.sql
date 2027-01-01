-- 2-3h-4 공고 꾸미기와 채용 페이지(PRD 5.2 v1.30.116, P1~P6).
-- 회사 공통(로고, 회사 색, 일하는 환경)은 ats_brand, 공고마다 다른 대표 이미지는 ats_posting_looks에 둔다.
-- 그림은 서버가 새로 저장한 JPG·PNG만 들어온다. 원본과 사진 정보는 남기지 않는다.
CREATE TABLE ats_brand (
  tenant_id uuid PRIMARY KEY DEFAULT app_tenant_id() REFERENCES tenants(id),
  color text NOT NULL DEFAULT '#1b1d22' CHECK (color ~ '^#[0-9a-f]{6}$'),
  workplace text[] NOT NULL DEFAULT '{}' CHECK (cardinality(workplace) <= 8
    AND array_position(workplace, NULL) IS NULL AND char_length(array_to_string(workplace, '')) <= 320),
  logo bytea CHECK (octet_length(logo) <= 524288 AND substring(logo FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE TABLE ats_posting_looks (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  preset integer NOT NULL DEFAULT 1 CHECK (preset BETWEEN 1 AND 3),
  image bytea CHECK (octet_length(image) <= 2097152 AND substring(image FROM 1 FOR 3) = '\xffd8ff'::bytea),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, posting_id),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- tagline: 한 줄 소개(공고 글). workplace: 게시할 때 고정한 일하는 환경. 앱은 직접 바꿀 수 없다.
ALTER TABLE ats_postings
  ADD COLUMN tagline text NOT NULL DEFAULT '' CHECK (char_length(tagline) <= 100),
  ADD COLUMN workplace text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
GRANT UPDATE (tagline) ON ats_postings TO app_user;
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
    NEW.workplace := '{}';
    NEW.change_reason := NULL;
    NEW.published_at := NULL;
    NEW.closed_at := NULL;
    NEW.ended_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION '그사이 공고가 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  v_changed := (NEW.title, NEW.employment_type, NEW.headcount, NEW.work_location, NEW.summary,
      NEW.responsibilities, NEW.requirements, NEW.preferred, NEW.conditions, NEW.process,
      NEW.closes_on, NEW.form, NEW.tagline)
    IS DISTINCT FROM (OLD.title, OLD.employment_type, OLD.headcount, OLD.work_location, OLD.summary,
      OLD.responsibilities, OLD.requirements, OLD.preferred, OLD.conditions, OLD.process,
      OLD.closes_on, OLD.form, OLD.tagline);
  IF OLD.status <> 'draft' AND (NEW.org_id, NEW.job_code_id, NEW.headcount_plan_id)
    IS DISTINCT FROM (OLD.org_id, OLD.job_code_id, OLD.headcount_plan_id) THEN
    RAISE EXCEPTION '게시한 공고의 조직·직무는 바꿀 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  NEW.retention_days := OLD.retention_days;
  NEW.workplace := OLD.workplace;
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
    -- 지원자가 보고 지원한 내용이 바뀌지 않게 게시할 때의 일하는 환경을 고정한다(P2).
    NEW.workplace := coalesce(
      (SELECT b.workplace FROM public.ats_brand b WHERE b.tenant_id = NEW.tenant_id), '{}');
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
      'workplace', to_jsonb(NEW.workplace)),
    public.app_user_id());
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_brand_check
  BEFORE INSERT OR UPDATE ON ats_brand
  FOR EACH ROW EXECUTE FUNCTION check_ats_settings();
--> statement-breakpoint
-- 대표 이미지는 공고를 고칠 수 있는 사람이 작성 중이거나 게시한 공고에서만 바꾼다.
CREATE FUNCTION check_ats_posting_look() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id()
    OR (NEW.posting_id = ANY (public.app_ats_review_postings())) IS NOT TRUE THEN
    RAISE EXCEPTION '이 공고를 꾸밀 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  IF NEW.version <> (CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE OLD.version + 1 END)
    OR (TG_OP = 'UPDATE' AND NEW.posting_id <> OLD.posting_id) THEN
    RAISE EXCEPTION '그사이 대표 이미지가 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ats_postings p
    WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.posting_id AND p.status IN ('draft', 'published')) THEN
    RAISE EXCEPTION '마감하거나 종료한 공고는 꾸밀 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_posting_looks_check
  BEFORE INSERT OR UPDATE ON ats_posting_looks
  FOR EACH ROW EXECUTE FUNCTION check_ats_posting_look();
--> statement-breakpoint
-- 지원자에게 보일 전형 절차(P3). 단계의 이름과 순서만 주고 번호·종류·지운 단계는 주지 않는다.
-- 공고를 볼 수 있는 사람(HR, 경영진)과 로그인하지 않은 채용 페이지 처리만 쓴다.
CREATE FUNCTION app_ats_posting_flow(p_posting uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce((
    SELECT array_agg(x.value ->> 'name' ORDER BY x.no)
    FROM public.ats_posting_stages s
    JOIN public.ats_postings p ON p.tenant_id = s.tenant_id AND p.id = s.posting_id
    CROSS JOIN LATERAL jsonb_array_elements(s.stages) WITH ORDINALITY AS x(value, no)
    WHERE s.tenant_id = public.app_tenant_id() AND s.posting_id = p_posting
      AND NOT x.value ? 'retired'
      AND public.app_ats_actor()
      AND (public.app_has_role('executive') OR public.app_ats_write_orgs() IS NULL
        OR p.org_id = ANY (public.app_ats_write_orgs()))
  ), '{}')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION check_ats_posting_look(), app_ats_posting_flow(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_posting_flow(uuid) TO app_user;
--> statement-breakpoint
REVOKE ALL ON ats_brand, ats_posting_looks FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_brand ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_posting_looks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_brand TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_brand AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor())) WITH CHECK ((SELECT public.app_ats_actor()));
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_posting_looks TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_posting_looks AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor())) WITH CHECK ((SELECT public.app_ats_actor()));
--> statement-breakpoint
-- 회사 공통은 HR 담당자와 경영진이 읽고 전사 HR만 바꾼다.
CREATE POLICY read_scope ON ats_brand AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT public.app_is_system() OR public.app_has_role('hr') OR public.app_has_role('executive')));
--> statement-breakpoint
-- 대표 이미지는 공고를 볼 수 있는 사람만 본다(공고의 RLS를 그대로 따른다).
CREATE POLICY read_scope ON ats_posting_looks AS RESTRICTIVE FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM public.ats_postings p WHERE p.id = posting_id));
--> statement-breakpoint
CREATE POLICY write_scope ON ats_brand AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK ((SELECT public.app_is_system() OR public.app_has_role('hr', true)));
--> statement-breakpoint
CREATE POLICY update_scope ON ats_brand AS RESTRICTIVE FOR UPDATE TO app_user
  USING ((SELECT public.app_is_system() OR public.app_has_role('hr', true)))
  WITH CHECK ((SELECT public.app_is_system() OR public.app_has_role('hr', true)));
--> statement-breakpoint
CREATE POLICY write_scope ON ats_posting_looks AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
CREATE POLICY update_scope ON ats_posting_looks AS RESTRICTIVE FOR UPDATE TO app_user
  USING (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]))
  WITH CHECK (posting_id = ANY ((SELECT public.app_ats_review_postings())::uuid[]));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (color, workplace, logo, version) ON ats_brand TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (preset, image, version) ON ats_posting_looks TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_brand, ats_posting_looks TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_brand FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_posting_looks FOR SELECT TO operator_archive_check_owner USING (true);
