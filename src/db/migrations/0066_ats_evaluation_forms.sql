-- 2-3g-3 평가표 확장(PRD 5.2, W8~W12): 점수 기준·질문·면접마다 다른 항목, 서식, 평가 임시 저장.
-- 항목(items)의 새 값은 모두 선택이다: questions(글 3개까지), anchors([1점, 3점, 5점]), skip(이 항목을 쓰지 않는 면접 번호).
ALTER TABLE ats_interview_plans DROP CONSTRAINT ats_interview_plans_items_check;
--> statement-breakpoint
ALTER TABLE ats_interview_plans ADD CONSTRAINT ats_interview_plans_items_check
  CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 10 AND pg_column_size(items) <= 80000);
--> statement-breakpoint
-- 면접관에게는 자기 면접에서 쓰는 항목만 준다.
CREATE OR REPLACE FUNCTION app_ats_my_interviews()
RETURNS TABLE (assignment_id uuid, application_id uuid, title text, round_name text, items_version integer, items jsonb, form jsonb,
  assigned_at timestamptz, submitted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, m.application_id, p.title, n.rounds[m.round], n.items_version,
    (SELECT coalesce(jsonb_agg(i.value - 'skip' ORDER BY i.ordinality), '[]'::jsonb)
      FROM jsonb_array_elements(n.items) WITH ORDINALITY AS i(value, ordinality)
      WHERE NOT coalesce(i.value -> 'skip', '[]'::jsonb) @> to_jsonb(m.round)),
    r.content -> 'form', m.assigned_at, e.submitted_at
  FROM public.ats_interview_assignments m
  JOIN public.ats_applications a ON a.tenant_id = m.tenant_id AND a.id = m.application_id
  JOIN public.ats_postings p ON p.tenant_id = m.tenant_id AND p.id = m.posting_id
  JOIN public.ats_interview_plans n ON n.tenant_id = m.tenant_id AND n.posting_id = m.posting_id
  LEFT JOIN public.ats_posting_revisions r ON r.tenant_id = a.tenant_id AND r.posting_id = a.posting_id
    AND r.version = a.posting_version
  LEFT JOIN public.ats_evaluations e ON e.tenant_id = m.tenant_id AND e.assignment_id = m.id
  WHERE m.tenant_id = public.app_tenant_id() AND m.id = ANY ((SELECT public.app_ats_my_assignments())::uuid[])
  ORDER BY e.submitted_at NULLS FIRST, m.assigned_at, m.id
$$;
--> statement-breakpoint
-- 회사 공용 평가표 서식. 공고로 복사해 쓰므로 고치거나 지워도 공고는 바뀌지 않는다.
CREATE TABLE ats_evaluation_templates (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  rounds text[] NOT NULL CHECK (cardinality(rounds) BETWEEN 1 AND 5),
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 10
    AND pg_column_size(items) <= 80000),
  created_by uuid,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id)
);
--> statement-breakpoint
-- 쓰던 평가. 배정된 본인만 읽고 쓰며, 평가를 내면 지운다.
CREATE TABLE ats_evaluation_drafts (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  assignment_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  -- 마지막으로 저장한 창. 같은 창이면 응답을 못 받았어도 이어서 저장한다.
  writer uuid NOT NULL,
  -- 쓸 때 보던 평가 항목의 버전. 바뀌었으면 점수를 그대로 옮기지 않는다.
  items_version integer NOT NULL,
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND pg_column_size(sealed) <= 200000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, assignment_id),
  FOREIGN KEY (tenant_id, assignment_id) REFERENCES ats_interview_assignments(tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE FUNCTION check_ats_evaluation_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.created_by := CASE WHEN TG_OP = 'INSERT' THEN public.app_user_id() ELSE OLD.created_by END;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_evaluation_templates_check BEFORE INSERT OR UPDATE ON ats_evaluation_templates
  FOR EACH ROW EXECUTE FUNCTION check_ats_evaluation_template();
--> statement-breakpoint
CREATE FUNCTION check_ats_evaluation_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  m public.ats_interview_assignments;
BEGIN
  -- 평가 제출(공유 잠금)과 겹치면 한쪽이 기다린다. 낸 뒤에 임시 저장이 남지 않게 한다.
  -- 서비스는 INSERT ... ON CONFLICT로만 저장한다. 그래야 제출과 같은 순서(배정 → 초안)로 잠가 교착이 없다.
  SELECT * INTO m FROM public.ats_interview_assignments x
    WHERE x.tenant_id = public.app_tenant_id() AND x.id = NEW.assignment_id FOR NO KEY UPDATE;
  IF NEW.tenant_id IS DISTINCT FROM public.app_tenant_id() OR m.id IS NULL OR m.ended_at IS NOT NULL
    OR public.app_is_system() OR public.app_user_id() IS DISTINCT FROM m.user_id
    OR public.app_ats_actor() IS NOT TRUE OR public.app_ats_can_interview(m.user_id) IS NOT TRUE THEN
    RAISE EXCEPTION '배정된 면접관만 평가할 수 있습니다.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ats_evaluations e
      WHERE e.tenant_id = m.tenant_id AND e.assignment_id = m.id) THEN
    RAISE EXCEPTION '이미 평가를 냈습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_evaluation_submitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
  ELSIF NEW.assignment_id <> OLD.assignment_id OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION '그사이 다른 곳에서 임시 저장했습니다.' USING ERRCODE = '23514', CONSTRAINT = 'ats_draft_stale';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_evaluation_drafts_check BEFORE INSERT OR UPDATE ON ats_evaluation_drafts
  FOR EACH ROW EXECUTE FUNCTION check_ats_evaluation_draft();
--> statement-breakpoint
CREATE FUNCTION drop_ats_evaluation_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.ats_evaluation_drafts d
    WHERE d.tenant_id = NEW.tenant_id AND d.assignment_id = NEW.assignment_id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ats_evaluations_drop_draft AFTER INSERT ON ats_evaluations
  FOR EACH ROW EXECUTE FUNCTION drop_ats_evaluation_draft();
--> statement-breakpoint
REVOKE ALL ON FUNCTION check_ats_evaluation_template(), check_ats_evaluation_draft(), drop_ats_evaluation_draft() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ats_evaluation_templates, ats_evaluation_drafts FROM PUBLIC, app_user;
--> statement-breakpoint
ALTER TABLE ats_evaluation_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ats_evaluation_drafts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_evaluation_templates TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ats_evaluation_drafts TO app_user
  USING (tenant_id = public.app_tenant_id()) WITH CHECK (tenant_id = public.app_tenant_id());
--> statement-breakpoint
-- 서식은 HR 담당자가 함께 쓴다. 고치고 지우는 일은 만든 사람과 전사 HR만 한다.
CREATE POLICY actor_required ON ats_evaluation_templates AS RESTRICTIVE TO app_user
  USING ((SELECT public.app_ats_actor() AND NOT public.app_is_system() AND public.app_has_role('hr')))
  WITH CHECK ((SELECT public.app_ats_actor() AND NOT public.app_is_system() AND public.app_has_role('hr')));
--> statement-breakpoint
CREATE POLICY update_scope ON ats_evaluation_templates AS RESTRICTIVE FOR UPDATE TO app_user
  USING (created_by = (SELECT public.app_user_id()) OR (SELECT public.app_has_role('hr', true)));
--> statement-breakpoint
CREATE POLICY delete_scope ON ats_evaluation_templates AS RESTRICTIVE FOR DELETE TO app_user
  USING (created_by = (SELECT public.app_user_id()) OR (SELECT public.app_has_role('hr', true)));
--> statement-breakpoint
-- 배정이 끝나거나 휴직하면 본인도 읽지 못한다(V5와 같은 범위).
CREATE POLICY actor_required ON ats_evaluation_drafts AS RESTRICTIVE TO app_user
  USING (assignment_id = ANY ((SELECT public.app_ats_my_assignments())::uuid[]))
  WITH CHECK (assignment_id = ANY ((SELECT public.app_ats_my_assignments())::uuid[]));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE, UPDATE (rounds, items) ON ats_evaluation_templates TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (version, writer, items_version, sealed) ON ats_evaluation_drafts TO app_user;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON ats_evaluation_templates, ats_evaluation_drafts TO operator_archive_check_owner;
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_evaluation_templates FOR SELECT TO operator_archive_check_owner USING (true);
--> statement-breakpoint
CREATE POLICY operator_archive_check_select ON ats_evaluation_drafts FOR SELECT TO operator_archive_check_owner USING (true);
