-- A2a-3: 정합성 검사/문항 확인/게시 사건. 세 표 모두 추가 전용이며 원문·문항ID·문서key를 두지 않는다.
-- 검사와 확인은 판+상태 순번에 묶는다. 게시나 중단이 생기면 순번이 올라 이전 확인을 쓸 수 없다.
CREATE TABLE helpdesk_policy_checks (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), draft_id uuid NOT NULL, revision integer NOT NULL,
 state_seq integer NOT NULL CHECK(state_seq BETWEEN 0 AND 1999999999),
 case_count integer NOT NULL CHECK(case_count BETWEEN 1 AND 100),
 checker text NOT NULL CHECK(checker ~ '^[a-z0-9-]{1,40}$'),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 PRIMARY KEY(tenant_id,draft_id,revision,state_seq,checker),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES helpdesk_policy_link_sets(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_case_reviews (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), draft_id uuid NOT NULL, revision integer NOT NULL, state_seq integer NOT NULL,
 checker text NOT NULL, case_index integer NOT NULL CHECK(case_index BETWEEN 0 AND 99),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 -- 확인자가 권한을 잃으면 다른 전사HR이 같은 문항을 다시 확인할 수 있어야 한다.
 PRIMARY KEY(tenant_id,draft_id,revision,state_seq,checker,case_index,created_by),
 FOREIGN KEY(tenant_id,draft_id,revision,state_seq,checker) REFERENCES helpdesk_policy_checks(tenant_id,draft_id,revision,state_seq,checker),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE helpdesk_policy_events (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id(), draft_id uuid NOT NULL,
 seq integer NOT NULL CHECK(seq BETWEEN 1 AND 1999999999),
 kind text NOT NULL CHECK(kind IN ('publish','stop_document','stop_all')),
 revision integer NOT NULL, document_id uuid, request_id uuid NOT NULL,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), write_transaction_id text,
 PRIMARY KEY(tenant_id,draft_id,seq), UNIQUE(tenant_id,created_by,request_id),
 CHECK((kind='stop_document')=(document_id IS NOT NULL)),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES helpdesk_policy_link_sets(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,draft_id,document_id) REFERENCES helpdesk_policy_document_owners(tenant_id,draft_id,document_id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
-- 이미 게시한 판은 중단 뒤에도 다시 게시할 수 없다.
CREATE UNIQUE INDEX helpdesk_policy_events_publish_once ON helpdesk_policy_events(tenant_id,draft_id,revision) WHERE kind='publish';
--> statement-breakpoint
ALTER TABLE helpdesk_policy_checks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_case_reviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_policy_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_checks USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_case_reviews USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_policy_events USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_checks AS RESTRICTIVE USING(app_helpdesk_package_manager()) WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_case_reviews AS RESTRICTIVE USING(app_helpdesk_package_manager()) WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
CREATE POLICY manager_only ON helpdesk_policy_events AS RESTRICTIVE USING(app_helpdesk_package_manager()) WITH CHECK(app_helpdesk_package_manager() AND created_by=app_user_id());
--> statement-breakpoint
REVOKE ALL ON helpdesk_policy_checks,helpdesk_policy_case_reviews,helpdesk_policy_events FROM PUBLIC,app_user;
--> statement-breakpoint
GRANT SELECT,INSERT ON helpdesk_policy_checks,helpdesk_policy_case_reviews,helpdesk_policy_events TO app_user;
--> statement-breakpoint
GRANT SELECT(tenant_id) ON helpdesk_policy_checks,helpdesk_policy_case_reviews,helpdesk_policy_events TO operator_archive_check_owner;
--> statement-breakpoint
CREATE TRIGGER policy_check_transaction BEFORE INSERT ON helpdesk_policy_checks FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_case_review_transaction BEFORE INSERT ON helpdesk_policy_case_reviews FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
CREATE TRIGGER policy_event_transaction BEFORE INSERT ON helpdesk_policy_events FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
-- 확인자가 지금도 전사HR인지 여부만 알려 준다. 계정 정보는 돌려주지 않는다.
CREATE FUNCTION app_helpdesk_reviewer_ok(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT app_helpdesk_package_manager() AND EXISTS(
  SELECT 1 FROM public.users u JOIN public.user_roles r ON r.tenant_id=u.tenant_id AND r.user_id=u.id AND r.role='hr' AND r.scope='all'
  WHERE u.tenant_id=app_tenant_id() AND u.id=p_user AND u.disabled_at IS NULL AND (u.employee_id IS NULL OR EXISTS(
   SELECT 1 FROM public.app_emp_state(app_tenant_id(),app_today(),u.employee_id) s WHERE s.dimension='status' AND s.text_value IN ('active','leave'))))
$$;
--> statement-breakpoint
-- 검사/확인은 현재 판과 현재 순번에만 추가한다. 과거 상태의 증거를 나중에 만들 수 없다.
CREATE FUNCTION guard_policy_review() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE action_name text; expected jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('helpdesk.policy:'||NEW.tenant_id::text,0));
 IF NOT app_helpdesk_package_manager() OR NEW.created_by<>app_user_id()
  OR NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_drafts d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.draft_id AND d.revision=NEW.revision)
  OR NEW.state_seq<>(SELECT coalesce(max(e.seq),0) FROM public.helpdesk_policy_events e WHERE e.tenant_id=NEW.tenant_id AND e.draft_id=NEW.draft_id)
 THEN RAISE EXCEPTION 'Current policy state required'; END IF;
 IF TG_TABLE_NAME='helpdesk_policy_case_reviews' THEN
  IF NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_checks c WHERE c.tenant_id=NEW.tenant_id AND c.draft_id=NEW.draft_id AND c.revision=NEW.revision AND c.state_seq=NEW.state_seq AND c.checker=NEW.checker AND NEW.case_index<c.case_count)
  THEN RAISE EXCEPTION 'Passed policy check required'; END IF;
  action_name:='helpdesk.package.case.confirm'; expected:=jsonb_build_object('index',NEW.case_index);
 ELSE action_name:='helpdesk.package.check'; expected:=jsonb_build_object('passed',true); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.draft_id AND a.actor_user_id=app_user_id()
  AND a.action=action_name AND a.detail->>'revision'=NEW.revision::text AND a.detail->>'seq'=NEW.state_seq::text AND a.detail @> expected AND a.write_transaction_id=txid_current()::text)
 THEN RAISE EXCEPTION 'Policy review audit required'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_check_guard BEFORE INSERT ON helpdesk_policy_checks FOR EACH ROW EXECUTE FUNCTION guard_policy_review();
--> statement-breakpoint
CREATE TRIGGER policy_case_review_guard BEFORE INSERT ON helpdesk_policy_case_reviews FOR EACH ROW EXECUTE FUNCTION guard_policy_review();
--> statement-breakpoint
CREATE FUNCTION guard_policy_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('helpdesk.policy:'||NEW.tenant_id::text,0));
 IF NOT app_helpdesk_package_manager() OR NEW.created_by<>app_user_id()
  OR NEW.seq<>(SELECT coalesce(max(e.seq),0)+1 FROM public.helpdesk_policy_events e WHERE e.tenant_id=NEW.tenant_id AND e.draft_id=NEW.draft_id)
 THEN RAISE EXCEPTION 'Current policy state required'; END IF;
 -- 사건마다 커밋 시점의 규정 상태와 대조하므로 한 트랜잭션에 하나만 허용한다.
 IF EXISTS(SELECT 1 FROM public.helpdesk_policy_events e WHERE e.tenant_id=NEW.tenant_id AND e.draft_id=NEW.draft_id AND e.write_transaction_id=txid_current()::text)
 THEN RAISE EXCEPTION 'One policy event per transaction'; END IF;
 IF NEW.kind='publish' THEN
  IF NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_drafts d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.draft_id AND d.revision=NEW.revision)
  THEN RAISE EXCEPTION 'Current policy revision required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_checks c WHERE c.tenant_id=NEW.tenant_id AND c.draft_id=NEW.draft_id AND c.revision=NEW.revision AND c.state_seq=NEW.seq-1
   AND c.case_count=(SELECT count(DISTINCT r.case_index) FROM public.helpdesk_policy_case_reviews r WHERE r.tenant_id=c.tenant_id AND r.draft_id=c.draft_id AND r.revision=c.revision AND r.state_seq=c.state_seq AND r.checker=c.checker
    AND r.created_by IN (SELECT x.created_by FROM (SELECT DISTINCT y.created_by FROM public.helpdesk_policy_case_reviews y WHERE y.tenant_id=c.tenant_id AND y.draft_id=c.draft_id AND y.revision=c.revision AND y.state_seq=c.state_seq) x WHERE app_helpdesk_reviewer_ok(x.created_by))))
  THEN RAISE EXCEPTION 'Policy check and every case review required'; END IF;
 ELSIF NEW.revision IS DISTINCT FROM (SELECT e.revision FROM public.helpdesk_policy_events e WHERE e.tenant_id=NEW.tenant_id AND e.draft_id=NEW.draft_id AND e.kind='publish' ORDER BY e.seq DESC LIMIT 1)
 THEN RAISE EXCEPTION 'Published policy revision required'; END IF;
 -- 실제로 내릴 규정이 없는 중단은 순번만 올려 기존 확인을 무효로 만들므로 받지 않는다.
 IF NEW.kind<>'publish' AND NOT EXISTS(SELECT 1 FROM public.helpdesk_policy_document_owners o JOIN public.helpdesk_versions v ON v.tenant_id=o.tenant_id AND v.document_id=o.document_id
  WHERE o.tenant_id=NEW.tenant_id AND o.draft_id=NEW.draft_id AND v.status='published' AND (NEW.kind='stop_all' OR o.document_id=NEW.document_id))
 THEN RAISE EXCEPTION 'Published regulation required'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_event_guard BEFORE INSERT ON helpdesk_policy_events FOR EACH ROW EXECUTE FUNCTION guard_policy_event();
--> statement-breakpoint
-- 소유 규정의 상태는 같은 트랜잭션의 게시 사건이 정한 대상만 바꿀 수 있다.
CREATE OR REPLACE FUNCTION guard_owned_regulation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p_draft uuid;
BEGIN
 SELECT o.draft_id INTO p_draft FROM public.helpdesk_policy_document_owners o WHERE o.tenant_id=NEW.tenant_id AND o.document_id=NEW.document_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  IF NOT app_helpdesk_package_manager() OR NEW.status<>'draft' OR NEW.created_by<>app_user_id() THEN RAISE EXCEPTION 'Policy draft manager required'; END IF;
  RETURN NEW;
 END IF;
 IF app_is_system() AND app_actor_ok() AND (to_jsonb(NEW)-'sealed') IS NOT DISTINCT FROM (to_jsonb(OLD)-'sealed') THEN RETURN NEW; END IF;
 IF app_helpdesk_package_manager() AND EXISTS(
  SELECT 1 FROM public.helpdesk_policy_events e WHERE e.tenant_id=NEW.tenant_id AND e.draft_id=p_draft AND e.created_by=app_user_id() AND e.write_transaction_id=txid_current()::text
   AND CASE
    WHEN OLD.status='draft' AND NEW.status='published' THEN e.kind='publish' AND EXISTS(
     SELECT 1 FROM public.helpdesk_policy_link_documents l WHERE l.tenant_id=e.tenant_id AND l.draft_id=e.draft_id AND l.revision=e.revision AND l.version_id=NEW.id)
    WHEN OLD.status='published' AND NEW.status='stopped' THEN e.kind='stop_all' OR (e.kind='stop_document' AND e.document_id=NEW.document_id) OR (e.kind='publish' AND NOT EXISTS(
     SELECT 1 FROM public.helpdesk_policy_link_documents l WHERE l.tenant_id=e.tenant_id AND l.draft_id=e.draft_id AND l.revision=e.revision AND l.version_id=NEW.id))
    ELSE false END)
 THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Policy owned regulations require package workflow';
END $$;
--> statement-breakpoint
-- 사건과 실제 규정 상태가 커밋 시점에 어긋나면 전체를 거부한다.
CREATE FUNCTION check_policy_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE live integer; matched integer; expected integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=NEW.tenant_id AND a.target_id=NEW.draft_id AND a.actor_user_id=NEW.created_by
  AND a.action=CASE WHEN NEW.kind='publish' THEN 'helpdesk.package.publish' ELSE 'helpdesk.package.stop' END
  AND a.detail->>'revision'=NEW.revision::text AND a.detail->>'seq'=NEW.seq::text AND a.write_transaction_id=NEW.write_transaction_id)
 THEN RAISE EXCEPTION 'Policy event audit required'; END IF;
 IF NEW.kind='publish' THEN
  SELECT s.document_count INTO expected FROM public.helpdesk_policy_link_sets s WHERE s.tenant_id=NEW.tenant_id AND s.draft_id=NEW.draft_id AND s.revision=NEW.revision;
  SELECT count(*) INTO matched FROM public.helpdesk_policy_link_documents l JOIN public.helpdesk_versions v ON v.tenant_id=l.tenant_id AND v.id=l.version_id
   WHERE l.tenant_id=NEW.tenant_id AND l.draft_id=NEW.draft_id AND l.revision=NEW.revision AND v.status='published' AND v.published_by=NEW.created_by
    AND v.effective_from<=app_today() AND (v.effective_to IS NULL OR v.effective_to>=app_today());
 ELSE expected:=0; matched:=0; END IF;
 SELECT count(*) INTO live FROM public.helpdesk_policy_document_owners o JOIN public.helpdesk_versions v ON v.tenant_id=o.tenant_id AND v.document_id=o.document_id
  WHERE o.tenant_id=NEW.tenant_id AND o.draft_id=NEW.draft_id AND v.status='published' AND (NEW.kind<>'stop_document' OR o.document_id=NEW.document_id);
 IF matched<>expected OR live<>expected OR (NEW.kind='publish' AND expected=0) THEN RAISE EXCEPTION 'Policy event and regulation state must match'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER policy_event_complete AFTER INSERT ON helpdesk_policy_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_policy_event();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_helpdesk_reviewer_ok(uuid),guard_policy_review(),guard_policy_event(),check_policy_event() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_helpdesk_reviewer_ok(uuid) TO app_user;
