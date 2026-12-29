-- 2-3a 채용 공고(PRD 5.2, v1.30.98 R4·R6·R7).
-- 공고, 게시한 뒤의 변경 이력(트리거만 기록), 지원자 정보 보관 기간 설정.
-- Amazon RDS 비슈퍼유저 호환: REVOKE FROM PUBLIC/app_user, TO app_user RLS, operator_archive_check_owner 최소 정책, FORCE RLS 미사용.
CREATE TABLE ats_settings (
  tenant_id uuid PRIMARY KEY DEFAULT app_tenant_id() REFERENCES tenants(id),
  retention_days integer NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 14 AND 180),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE TABLE ats_postings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  org_id uuid NOT NULL,
  job_code_id uuid,
  headcount_plan_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed', 'ended')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  employment_type text NOT NULL CHECK (employment_type IN ('regular', 'contract', 'part_time', 'intern')),
  headcount integer NOT NULL CHECK (headcount BETWEEN 1 AND 1000),
  work_location text NOT NULL DEFAULT '' CHECK (char_length(work_location) <= 200),
  summary text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 1000),
  responsibilities text[] NOT NULL DEFAULT '{}' CHECK (cardinality(responsibilities) <= 30),
  requirements text[] NOT NULL DEFAULT '{}' CHECK (cardinality(requirements) <= 30),
  preferred text[] NOT NULL DEFAULT '{}' CHECK (cardinality(preferred) <= 30),
  conditions text NOT NULL DEFAULT '' CHECK (char_length(conditions) <= 2000),
  process text NOT NULL DEFAULT '' CHECK (char_length(process) <= 1000),
  closes_on date CHECK (closes_on BETWEEN '1970-01-01' AND '2100-12-31'),
  form jsonb NOT NULL CHECK (jsonb_typeof(form) = 'object' AND pg_column_size(form) <= 16384),
  change_reason text CHECK (char_length(change_reason) BETWEEN 1 AND 200),
  retention_days integer CHECK (retention_days BETWEEN 14 AND 180),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  published_at timestamptz,
  closed_at timestamptz,
  ended_at timestamptz,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, job_code_id) REFERENCES codes(tenant_id, id),
  FOREIGN KEY (tenant_id, headcount_plan_id) REFERENCES hris_headcount_plans(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX ats_postings_status ON ats_postings(tenant_id, status, updated_at DESC);
--> statement-breakpoint
CREATE INDEX ats_postings_plan ON ats_postings(tenant_id, headcount_plan_id) WHERE headcount_plan_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE ats_posting_revisions (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  posting_id uuid NOT NULL,
  version integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('publish', 'edit', 'close', 'end')),
  reason text,
  content jsonb NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, posting_id, version),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES ats_postings(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 채용 화면을 쓸 수 있는 로그인 상태(ATS 구독, 중지되지 않은 재직·휴직 계정)
CREATE FUNCTION app_ats_actor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_system() OR (
    public.app_actor_ok()
    AND public.app_module_subscribed('ats', public.app_today())
    AND EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = public.app_user_id()
        AND u.tenant_id = public.app_tenant_id()
        AND u.disabled_at IS NULL
        AND NOT u.must_change_password
        AND (
          u.employee_id IS NULL
          OR EXISTS (
            SELECT 1 FROM public.app_emp_state(public.app_tenant_id(), public.app_today(), u.employee_id) s
            WHERE s.dimension = 'status' AND s.text_value IN ('active', 'leave')
          )
        )
    )
  )
$$;
--> statement-breakpoint
-- 공고를 만들고 고칠 수 있는 조직. NULL이면 전사. 리더로서 보는 조직은 포함하지 않는다. 항상 오늘 조직도 기준.
CREATE FUNCTION app_ats_write_orgs() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN public.app_is_system() OR public.app_has_role('hr', true) THEN NULL
    ELSE public.app_subtree(
      public.app_tenant_id(),
      ARRAY(
        SELECT unnest(r.org_ids) FROM public.user_roles r
        WHERE r.tenant_id = public.app_tenant_id() AND r.user_id = public.app_user_id()
          AND r.role = 'hr' AND r.scope = 'orgs'
      ),
      public.app_today()
    ) END
$$;
--> statement-breakpoint
-- 상태 순서, 게시 뒤 고정 항목, 보관 기간을 DB에서도 지킨다.
CREATE FUNCTION check_ats_posting() RETURNS trigger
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
      NEW.closes_on, NEW.form)
    IS DISTINCT FROM (OLD.title, OLD.employment_type, OLD.headcount, OLD.work_location, OLD.summary,
      OLD.responsibilities, OLD.requirements, OLD.preferred, OLD.conditions, OLD.process,
      OLD.closes_on, OLD.form);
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
  ELSIF NEW.status = 'closed' THEN
    NEW.closed_at := now();
  ELSE
    NEW.ended_at := now();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_postings_check
  BEFORE INSERT OR UPDATE ON ats_postings
  FOR EACH ROW EXECUTE FUNCTION check_ats_posting();
--> statement-breakpoint
CREATE FUNCTION check_ats_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.version <> (CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE OLD.version + 1 END) THEN
    RAISE EXCEPTION '그사이 채용 설정이 바뀌었습니다.' USING ERRCODE = '40001';
  END IF;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_settings_check
  BEFORE INSERT OR UPDATE ON ats_settings
  FOR EACH ROW EXECUTE FUNCTION check_ats_settings();
--> statement-breakpoint
-- 게시부터의 내용과 사유를 남긴다. 앱 역할은 이력을 직접 쓰거나 지울 수 없다.
CREATE FUNCTION record_ats_posting_revision() RETURNS trigger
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
      'closesOn', NEW.closes_on, 'form', NEW.form),
    public.app_user_id());
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_postings_revision
  AFTER UPDATE ON ats_postings
  FOR EACH ROW WHEN (NEW.status <> 'draft') EXECUTE FUNCTION record_ats_posting_revision();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_ats_actor(), app_ats_write_orgs(), check_ats_posting(), check_ats_settings(), record_ats_posting_revision() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ats_actor(), app_ats_write_orgs() TO app_user;
--> statement-breakpoint
REVOKE ALL ON ats_settings, ats_postings, ats_posting_revisions FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_postings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_posting_revisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_settings TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_postings TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_posting_revisions TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON ats_settings AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor())) WITH CHECK ((SELECT public.app_ats_actor()));
--> statement-breakpoint
CREATE POLICY actor_required ON ats_postings AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor())) WITH CHECK ((SELECT public.app_ats_actor()));
--> statement-breakpoint
CREATE POLICY actor_required ON ats_posting_revisions AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor())) WITH CHECK ((SELECT public.app_ats_actor()));
--> statement-breakpoint
-- 설정은 HR 담당자와 경영진이 읽고 전사 HR만 바꾼다.
CREATE POLICY read_scope ON ats_settings AS RESTRICTIVE FOR SELECT TO app_user
  USING ((SELECT public.app_is_system() OR public.app_has_role('hr') OR public.app_has_role('executive')));
--> statement-breakpoint
CREATE POLICY write_scope ON ats_settings AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK ((SELECT public.app_is_system() OR public.app_has_role('hr', true)));
--> statement-breakpoint
CREATE POLICY update_scope ON ats_settings AS RESTRICTIVE FOR UPDATE TO app_user
  USING ((SELECT public.app_is_system() OR public.app_has_role('hr', true)))
  WITH CHECK ((SELECT public.app_is_system() OR public.app_has_role('hr', true)));
--> statement-breakpoint
CREATE POLICY read_scope ON ats_postings AS RESTRICTIVE FOR SELECT TO app_user
  USING (
    (SELECT public.app_has_role('executive'))
    OR (SELECT public.app_ats_write_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_ats_write_orgs())::uuid[])
  );
--> statement-breakpoint
CREATE POLICY write_scope ON ats_postings AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (
    (SELECT public.app_ats_write_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_ats_write_orgs())::uuid[])
  );
--> statement-breakpoint
CREATE POLICY update_scope ON ats_postings AS RESTRICTIVE FOR UPDATE TO app_user
  USING (
    (SELECT public.app_ats_write_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_ats_write_orgs())::uuid[])
  )
  WITH CHECK (
    (SELECT public.app_ats_write_orgs()) IS NULL
    OR org_id = ANY ((SELECT public.app_ats_write_orgs())::uuid[])
  );
--> statement-breakpoint
-- 게시한 적 없는 공고만 지울 수 있다.
CREATE POLICY delete_scope ON ats_postings AS RESTRICTIVE FOR DELETE TO app_user
  USING (
    status = 'draft'
    AND ((SELECT public.app_ats_write_orgs()) IS NULL
      OR org_id = ANY ((SELECT public.app_ats_write_orgs())::uuid[]))
  );
--> statement-breakpoint
-- 이력은 공고를 볼 수 있는 사람만 본다(공고의 RLS를 그대로 따른다).
CREATE POLICY read_scope ON ats_posting_revisions AS RESTRICTIVE FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM public.ats_postings p WHERE p.id = posting_id));
--> statement-breakpoint
GRANT SELECT, INSERT ON ats_settings TO app_user;
--> statement-breakpoint
GRANT UPDATE (retention_days, version) ON ats_settings TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON ats_postings TO app_user;
--> statement-breakpoint
GRANT UPDATE (org_id, job_code_id, headcount_plan_id, status, title, employment_type, headcount,
  work_location, summary, responsibilities, requirements, preferred, conditions, process, closes_on,
  form, change_reason, version) ON ats_postings TO app_user;
--> statement-breakpoint
GRANT SELECT ON ats_posting_revisions TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_settings, ats_postings, ats_posting_revisions TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_settings FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_postings FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_posting_revisions FOR SELECT TO operator_archive_check_owner USING (true);
