-- 2-3h-6 공고의 경력·학력 조건과 늘어난 복지 항목(PRD 5.2 v1.30.120, L1~L6).
-- criteria: 정하지 않은 조건은 null이고 공고에 보이지 않는다. 값은 서비스가 확인한다(form과 같다).
ALTER TABLE ats_postings
  ADD COLUMN criteria jsonb NOT NULL
    DEFAULT '{"career": null, "min": null, "max": null, "degree": null, "expected": false}'
    CHECK (jsonb_typeof(criteria) = 'object' AND pg_column_size(criteria) <= 1024);
--> statement-breakpoint
-- 기본 항목 60개와 직접 추가 10개까지 담는다.
ALTER TABLE ats_brand DROP CONSTRAINT ats_brand_benefits_check,
  ADD CONSTRAINT ats_brand_benefits_check CHECK (CASE WHEN jsonb_typeof(benefits) = 'array'
    THEN jsonb_array_length(benefits) <= 70 AND char_length(benefits::text) <= 24000 ELSE false END);
--> statement-breakpoint
ALTER TABLE ats_postings DROP CONSTRAINT ats_postings_benefits_check,
  ADD CONSTRAINT ats_postings_benefits_check CHECK (CASE WHEN jsonb_typeof(benefits) = 'array'
    THEN jsonb_array_length(benefits) <= 70 AND char_length(benefits::text) <= 24000 ELSE false END);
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
      NEW.company_intro, NEW.benefits, NEW.criteria)
    IS DISTINCT FROM (OLD.title, OLD.employment_type, OLD.headcount, OLD.work_location, OLD.summary,
      OLD.responsibilities, OLD.requirements, OLD.preferred, OLD.conditions, OLD.process,
      OLD.closes_on, OLD.form, OLD.tagline, OLD.sections, OLD.team_intro, OLD.space_intro,
      OLD.company_intro, OLD.benefits, OLD.criteria);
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
      'companyIntro', NEW.company_intro, 'benefits', NEW.benefits, 'criteria', NEW.criteria),
    public.app_user_id());
  RETURN NULL;
END
$$;
--> statement-breakpoint
GRANT UPDATE (criteria) ON ats_postings TO app_user;
--> statement-breakpoint
-- 면접관 화면에도 낼 때 본 공고의 조건을 함께 준다(L4). 공고에 공개한 값이다.
DROP FUNCTION app_ats_my_interviews();
--> statement-breakpoint
-- items_version은 자기 면접의 항목 버전이다. others는 함께 배정된, 지금 볼 수 있는 면접관 수다.
CREATE FUNCTION app_ats_my_interviews()
RETURNS TABLE (assignment_id uuid, application_id uuid, title text, round_name text, items_version integer, items jsonb, form jsonb,
  criteria jsonb,
  assigned_at timestamptz, submitted_at timestamptz, seen_at timestamptz, items_at timestamptz, started boolean, others integer,
  asked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, m.application_id, p.title, (SELECT s ->> 'name' FROM public.ats_posting_stages t, jsonb_array_elements(t.stages) s
      WHERE t.tenant_id = m.tenant_id AND t.posting_id = m.posting_id AND (s ->> 'round')::integer = m.round),
    v.items_version, public.app_ats_round_items(n.items, m.round),
    r.content -> 'form', r.content -> 'criteria', m.assigned_at, e.submitted_at, m.seen_at, v.created_at,
    EXISTS (SELECT 1 FROM public.ats_evaluation_drafts d WHERE d.tenant_id = m.tenant_id AND d.assignment_id = m.id),
    (SELECT count(*)::integer FROM public.ats_interview_assignments o
      WHERE o.tenant_id = m.tenant_id AND o.application_id = m.application_id AND o.round = m.round
        AND o.id <> m.id AND o.ended_at IS NULL AND public.app_ats_can_interview(o.user_id)),
    EXISTS (SELECT 1 FROM public.ats_interviewer_changes c
      WHERE c.tenant_id = m.tenant_id AND c.assignment_id = m.id AND c.kind = 'schedule' AND c.seen_at IS NULL)
  FROM public.ats_interview_assignments m
  JOIN public.ats_applications a ON a.tenant_id = m.tenant_id AND a.id = m.application_id
  JOIN public.ats_postings p ON p.tenant_id = m.tenant_id AND p.id = m.posting_id
  JOIN public.ats_interview_plans n ON n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id
  JOIN public.ats_interview_plan_revisions v ON v.tenant_id = m.tenant_id AND v.posting_id = m.posting_id
    AND v.items_version = public.app_ats_round_version(m.tenant_id, m.posting_id, m.round)
  LEFT JOIN public.ats_posting_revisions r ON r.tenant_id = a.tenant_id AND r.posting_id = a.posting_id
    AND r.version = a.posting_version
  LEFT JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
  WHERE m.tenant_id = public.app_tenant_id() AND m.id = ANY ((SELECT public.app_ats_my_assignments())::uuid[])
  ORDER BY e.submitted_at NULLS FIRST, m.assigned_at, m.id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_ats_my_interviews() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_my_interviews() TO app_user;
