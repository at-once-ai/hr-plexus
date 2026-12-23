-- 1-8a: 초안은 HR 현재 범위에만 공개한다. 서명/발송 경로는 아직 없다.
CREATE FUNCTION app_econtract_active_user(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_user
    AND u.disabled_at IS NULL AND NOT u.must_change_password
    AND (u.employee_id IS NULL OR EXISTS (
      SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), u.employee_id) s
      WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))))
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_actor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT NOT app_is_system() AND app_actor_ok() AND app_econtract_active_user(app_user_id())
    AND app_module_subscribed('econtract', app_today())
$$;
--> statement-breakpoint
CREATE FUNCTION app_econtract_hr(p_employee uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT app_econtract_actor() AND app_has_role('hr') AND EXISTS (
    SELECT 1 FROM employees e WHERE e.tenant_id = app_tenant_id() AND e.id = p_employee AND e.registered
      AND (app_has_role('hr', true) OR EXISTS (
        SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
        WHERE s.dimension = 'primary_org' AND s.org_id = ANY(app_subtree(app_tenant_id(),
          ARRAY(SELECT unnest(r.org_ids) FROM user_roles r WHERE r.tenant_id = app_tenant_id()
            AND r.user_id = app_user_id() AND r.role = 'hr' AND r.scope = 'orgs'), app_today())))))
$$;
--> statement-breakpoint
-- 최소 bool만 반환한다. 임의 계정 목록/이메일/개인정보를 열어주지 않는다.
CREATE FUNCTION app_econtract_parties(p_employee uuid, p_employee_user uuid, p_company_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT app_econtract_hr(p_employee) AND p_employee_user <> p_company_user
    AND app_econtract_active_user(p_employee_user) AND app_econtract_active_user(p_company_user)
    AND EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = app_tenant_id() AND u.id = p_employee_user AND u.employee_id = p_employee)
    AND EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
      WHERE s.dimension = 'status' AND s.text_value IN ('active','leave'))
$$;
--> statement-breakpoint
CREATE TABLE econtract_drafts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
  employee_id uuid NOT NULL,
  employee_user_id uuid NOT NULL,
  company_signer_id uuid NOT NULL,
  template text NOT NULL CHECK (template = 'employment-v1'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','cancelled')),
  revision integer NOT NULL CHECK (revision > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (employee_user_id <> company_signer_id),
  FOREIGN KEY (tenant_id,employee_id) REFERENCES employees(tenant_id,id),
  FOREIGN KEY (tenant_id,employee_user_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,company_signer_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
CREATE TABLE econtract_revisions (
  tenant_id uuid NOT NULL DEFAULT app_tenant_id(),
  document_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  sealed jsonb NOT NULL CHECK (jsonb_typeof(sealed) = 'object' AND octet_length(sealed::text) <= 100000),
  write_transaction_id text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,document_id,revision),
  FOREIGN KEY (tenant_id,document_id) REFERENCES econtract_drafts(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);
--> statement-breakpoint
ALTER TABLE econtract_drafts ADD CONSTRAINT econtract_current_revision
  FOREIGN KEY (tenant_id,id,revision) REFERENCES econtract_revisions(tenant_id,document_id,revision)
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE TRIGGER econtract_revision_transaction BEFORE INSERT ON econtract_revisions
  FOR EACH ROW EXECUTE FUNCTION stamp_write_transaction();
--> statement-breakpoint
ALTER TABLE econtract_drafts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE econtract_revisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_drafts USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_drafts AS RESTRICTIVE USING (app_econtract_hr(employee_id)) WITH CHECK (app_econtract_hr(employee_id));
--> statement-breakpoint
CREATE POLICY create_draft ON econtract_drafts AS RESTRICTIVE FOR INSERT WITH CHECK (
  status = 'draft' AND revision = 1 AND created_by = app_user_id()
  AND app_econtract_parties(employee_id,employee_user_id,company_signer_id));
--> statement-breakpoint
CREATE POLICY tenant_isolation ON econtract_revisions USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
CREATE POLICY hr_only ON econtract_revisions AS RESTRICTIVE USING (EXISTS (
  SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = econtract_revisions.tenant_id AND d.id = document_id));
--> statement-breakpoint
CREATE POLICY new_revision ON econtract_revisions AS RESTRICTIVE FOR INSERT WITH CHECK (
  created_by = app_user_id() AND EXISTS (SELECT 1 FROM econtract_drafts d
    WHERE d.tenant_id = econtract_revisions.tenant_id AND d.id = document_id AND d.status = 'draft'
      AND econtract_revisions.revision IN (d.revision, d.revision + 1)
      AND app_econtract_parties(d.employee_id,d.employee_user_id,d.company_signer_id)));
--> statement-breakpoint
REVOKE ALL ON econtract_drafts, econtract_revisions FROM app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON econtract_drafts, econtract_revisions TO app_user;
--> statement-breakpoint
GRANT UPDATE (revision,status) ON econtract_drafts TO app_user;
--> statement-breakpoint
CREATE FUNCTION guard_econtract_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status <> 'draft' OR NOT app_econtract_hr(OLD.employee_id) THEN
    RAISE EXCEPTION 'Invalid contract transition';
  END IF;
  IF NEW.status = 'cancelled' THEN
    IF NEW.revision <> OLD.revision THEN RAISE EXCEPTION 'Invalid contract revision'; END IF;
  ELSIF NEW.status = 'draft' THEN
    IF NEW.revision <> OLD.revision + 1 OR NOT app_econtract_parties(OLD.employee_id,OLD.employee_user_id,OLD.company_signer_id) THEN
      RAISE EXCEPTION 'Invalid contract revision';
    END IF;
  ELSE RAISE EXCEPTION 'Invalid contract transition';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER econtract_draft_guard BEFORE UPDATE ON econtract_drafts FOR EACH ROW EXECUTE FUNCTION guard_econtract_draft();
--> statement-breakpoint
-- 감사·새 판·현재 포인터가 같은 트랜잭션에 없으면 커밋할 수 없다.
CREATE FUNCTION check_econtract_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE expected_action text;
BEGIN
  expected_action := CASE WHEN TG_OP = 'INSERT' THEN 'econtract.create'
    WHEN NEW.status = 'cancelled' THEN 'econtract.cancel' ELSE 'econtract.revise' END;
  IF NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.id
    AND a.actor_user_id = app_user_id() AND a.action = expected_action
    AND a.detail->>'revision' = NEW.revision::text AND a.write_transaction_id = txid_current()::text) THEN
    RAISE EXCEPTION 'Contract audit required';
  END IF;
  IF NEW.status = 'draft' AND NOT EXISTS (SELECT 1 FROM econtract_revisions v
    WHERE v.tenant_id = NEW.tenant_id AND v.document_id = NEW.id AND v.revision = NEW.revision
      AND v.created_by = app_user_id() AND v.write_transaction_id = txid_current()::text) THEN
    RAISE EXCEPTION 'Contract revision required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_write_check AFTER INSERT OR UPDATE ON econtract_drafts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_write();
--> statement-breakpoint
CREATE FUNCTION check_econtract_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM econtract_drafts d WHERE d.tenant_id = NEW.tenant_id
    AND d.id = NEW.document_id AND d.revision >= NEW.revision)
    OR NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id = NEW.tenant_id AND a.target_id = NEW.document_id
      AND a.actor_user_id = NEW.created_by AND a.detail->>'revision' = NEW.revision::text
      AND a.action = CASE WHEN NEW.revision = 1 THEN 'econtract.create' ELSE 'econtract.revise' END
      AND a.write_transaction_id = NEW.write_transaction_id) THEN
    RAISE EXCEPTION 'Contract revision pointer and audit required';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER econtract_revision_check AFTER INSERT ON econtract_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_econtract_revision();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_econtract_active_user(uuid), app_econtract_actor(), app_econtract_hr(uuid), app_econtract_parties(uuid,uuid,uuid), guard_econtract_draft(), check_econtract_write(), check_econtract_revision() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_econtract_actor(), app_econtract_hr(uuid), app_econtract_parties(uuid,uuid,uuid) TO app_user;
--> statement-breakpoint
-- 기존 고객사 정리 검사 전용 NOLOGIN 역할은 존재 유무만 검사한다. 본문/당사자 열은 허용하지 않는다.
GRANT SELECT (tenant_id) ON econtract_drafts, econtract_revisions TO operator_archive_check_owner;
