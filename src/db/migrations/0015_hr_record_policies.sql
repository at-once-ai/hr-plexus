-- 인사기록카드(PRD 14.9): 현재 HR 담당 범위를 리더·경영진 범위와 분리한다.
CREATE FUNCTION app_record_actor() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT app_is_system() OR (app_actor_ok() AND app_module_subscribed('hris', app_today()) AND EXISTS (
   SELECT 1 FROM users u WHERE u.id = app_user_id() AND u.tenant_id = app_tenant_id() AND u.disabled_at IS NULL
     AND (u.employee_id IS NULL OR EXISTS (SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), u.employee_id) s WHERE s.dimension = 'status' AND s.text_value IN ('active','leave')))
 ))
$$;
--> statement-breakpoint
CREATE FUNCTION app_record_hr(p_employee uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT app_is_system() OR (app_has_role('hr') AND EXISTS (
   SELECT 1 FROM employees e WHERE e.id = p_employee AND e.tenant_id = app_tenant_id() AND e.registered
    AND (app_has_role('hr', true) OR EXISTS (
      SELECT 1 FROM app_emp_state(app_tenant_id(), app_today(), p_employee) s
       WHERE s.dimension = 'primary_org' AND s.org_id = ANY(app_subtree(app_tenant_id(),
        ARRAY(SELECT unnest(r.org_ids) FROM user_roles r WHERE r.tenant_id = app_tenant_id() AND r.user_id = app_user_id() AND r.role = 'hr' AND r.scope = 'orgs'), app_today()))
    ))
 ))
$$;
--> statement-breakpoint
CREATE FUNCTION app_record_self(p_employee uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT EXISTS (SELECT 1 FROM users u JOIN employees e ON e.id = u.employee_id AND e.tenant_id = u.tenant_id
  WHERE u.id = app_user_id() AND u.tenant_id = app_tenant_id() AND e.id = p_employee AND e.registered)
$$;
--> statement-breakpoint
CREATE UNIQUE INDEX users_record_tenant_id ON users(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_card_versions ADD CONSTRAINT hr_card_version_employee FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_card_versions ADD CONSTRAINT hr_card_version_actor FOREIGN KEY(tenant_id,changed_by) REFERENCES users(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_card_blocks ADD CONSTRAINT hr_card_block_version_fk FOREIGN KEY(tenant_id,employee_id,section,version) REFERENCES hr_card_versions(tenant_id,employee_id,section,version);
--> statement-breakpoint
ALTER TABLE hr_card_requests ADD CONSTRAINT hr_card_request_employee FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_card_requests ADD CONSTRAINT hr_card_request_author FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_card_requests ADD CONSTRAINT hr_card_request_reviewer FOREIGN KEY(tenant_id,reviewed_by) REFERENCES users(tenant_id,id);
--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['hr_card_settings','hr_card_blocks','hr_card_versions','hr_card_requests'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  EXECUTE format('CREATE POLICY actor_required ON %I AS RESTRICTIVE USING ((SELECT app_record_actor())) WITH CHECK ((SELECT app_record_actor()))', t);
  EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['hr_card_blocks','hr_card_versions'] LOOP
  EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (section IN (''basic'',''education'',''career'',''certificate'',''family'',''bank''))', t, t || '_section');
 END LOOP;
END $$;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON hr_card_settings TO app_user;
--> statement-breakpoint
CREATE POLICY settings_read ON hr_card_settings AS RESTRICTIVE FOR SELECT USING (true);
--> statement-breakpoint
CREATE POLICY settings_insert ON hr_card_settings AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY settings_update ON hr_card_settings AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('sysadmin')) WITH CHECK (app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
GRANT SELECT,INSERT ON hr_card_blocks TO app_user;
--> statement-breakpoint
GRANT UPDATE(version) ON hr_card_blocks TO app_user;
--> statement-breakpoint
CREATE POLICY user_scope ON hr_card_blocks AS RESTRICTIVE FOR SELECT USING (app_record_hr(employee_id) OR app_record_self(employee_id));
--> statement-breakpoint
CREATE POLICY block_insert ON hr_card_blocks AS RESTRICTIVE FOR INSERT WITH CHECK (app_record_hr(employee_id));
--> statement-breakpoint
CREATE POLICY block_update ON hr_card_blocks AS RESTRICTIVE FOR UPDATE USING (app_record_hr(employee_id)) WITH CHECK (app_record_hr(employee_id));
--> statement-breakpoint
GRANT SELECT,INSERT ON hr_card_versions TO app_user;
--> statement-breakpoint
GRANT UPDATE(sealed) ON hr_card_versions TO app_user;
--> statement-breakpoint
CREATE POLICY user_scope ON hr_card_versions AS RESTRICTIVE FOR SELECT USING (app_record_hr(employee_id) OR (app_record_self(employee_id) AND version = (SELECT b.version FROM hr_card_blocks b WHERE b.tenant_id = hr_card_versions.tenant_id AND b.employee_id = hr_card_versions.employee_id AND b.section = hr_card_versions.section)));
--> statement-breakpoint
CREATE POLICY version_insert ON hr_card_versions AS RESTRICTIVE FOR INSERT WITH CHECK (app_record_hr(employee_id) AND (app_is_system() OR changed_by = app_user_id()));
--> statement-breakpoint
CREATE POLICY version_reencrypt ON hr_card_versions AS RESTRICTIVE FOR UPDATE USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
GRANT SELECT,INSERT ON hr_card_requests TO app_user;
--> statement-breakpoint
GRANT UPDATE(sealed,decision,status,reviewed_by,reviewed_at) ON hr_card_requests TO app_user;
--> statement-breakpoint
CREATE POLICY user_scope ON hr_card_requests AS RESTRICTIVE FOR SELECT USING (app_record_hr(employee_id) OR (created_by = app_user_id() AND app_record_self(employee_id)));
--> statement-breakpoint
CREATE POLICY request_insert ON hr_card_requests AS RESTRICTIVE FOR INSERT WITH CHECK (app_record_self(employee_id) AND created_by = app_user_id() AND status = 'pending' AND reviewed_by IS NULL AND decision IS NULL);
--> statement-breakpoint
CREATE POLICY request_update ON hr_card_requests AS RESTRICTIVE FOR UPDATE USING (app_record_hr(employee_id) OR (created_by = app_user_id() AND app_record_self(employee_id))) WITH CHECK (app_record_hr(employee_id) OR (created_by = app_user_id() AND app_record_self(employee_id)));
--> statement-breakpoint
CREATE FUNCTION guard_card_request() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$ BEGIN
 IF app_is_system() THEN RETURN NEW; END IF;
 IF OLD.status <> 'pending' OR NEW.status NOT IN ('approved','rejected','cancelled') OR NEW.reviewed_by IS DISTINCT FROM app_user_id() OR NEW.reviewed_at IS NULL OR NEW.sealed IS DISTINCT FROM OLD.sealed THEN
  RAISE EXCEPTION 'Invalid record request transition';
 END IF;
 IF NEW.status = 'cancelled' THEN
  IF OLD.created_by IS DISTINCT FROM app_user_id() OR NOT app_record_self(OLD.employee_id) THEN RAISE EXCEPTION 'Invalid record request actor'; END IF;
 ELSE
  IF NOT app_record_hr(OLD.employee_id) OR (NEW.status = 'approved' AND OLD.created_by = app_user_id()) OR (NEW.status = 'rejected' AND NEW.decision IS NULL) THEN RAISE EXCEPTION 'Invalid record request reviewer'; END IF;
 END IF;
 -- 상태만 직접 바꾸어 원본·이력·감사 없이 처리를 완료할 수 없다.
 -- 같은 트랜잭션의 버전/포인터/처리 감사가 먼저 생성되어야 한다.
 IF NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id = OLD.tenant_id
   AND a.action = 'record.' || NEW.status AND a.detail->>'requestId' = OLD.id::text
   AND NOT txid_visible_in_snapshot(a.xmin::text::bigint, txid_current_snapshot())) THEN
   RAISE EXCEPTION 'Record request audit required';
 END IF;
 IF NEW.status = 'approved' AND NOT EXISTS (
   SELECT 1 FROM hr_card_blocks b JOIN hr_card_versions v
    ON (v.tenant_id,v.employee_id,v.section,v.version) = (b.tenant_id,b.employee_id,b.section,b.version)
   WHERE b.tenant_id = OLD.tenant_id AND b.employee_id = OLD.employee_id AND b.section = OLD.section
    AND b.version = OLD.base_version + 1 AND v.changed_by = app_user_id()
    AND NOT txid_visible_in_snapshot(v.xmin::text::bigint, txid_current_snapshot())
    AND NOT txid_visible_in_snapshot(b.xmin::text::bigint, txid_current_snapshot())
 ) THEN RAISE EXCEPTION 'Record request version required'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER hr_card_request_guard BEFORE UPDATE ON hr_card_requests FOR EACH ROW EXECUTE FUNCTION guard_card_request();
