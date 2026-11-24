-- 증명서는 마지막 재직일과 현재 HR 범위를 분리해 판정한다(PRD14.10).
CREATE FUNCTION app_certificate_date(p_employee uuid) RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT CASE WHEN s.text_value = 'terminated' THEN s.effective_from - 1 ELSE app_today() END
 FROM employees e JOIN LATERAL (
  SELECT f.text_value,f.effective_from FROM emp_facts f WHERE f.tenant_id=e.tenant_id AND f.employee_id=e.id
   AND f.active AND f.dimension='status' AND NOT f.ended AND f.effective_from<=app_today()
   AND (f.effective_to IS NULL OR f.effective_to>=app_today()) ORDER BY f.effective_from DESC,f.created_at DESC LIMIT 1
 ) s ON true WHERE e.tenant_id=app_tenant_id() AND e.id=p_employee AND e.registered AND e.hire_date<=app_today()
$$;
--> statement-breakpoint
CREATE FUNCTION app_certificate_hr(p_employee uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT app_is_system() OR (app_has_role('hr') AND app_certificate_date(p_employee) IS NOT NULL AND
 (app_has_role('hr',true) OR EXISTS (
  SELECT 1 FROM app_emp_state(app_tenant_id(),app_certificate_date(p_employee),p_employee) s
  WHERE s.dimension='primary_org' AND s.org_id=ANY(app_subtree(app_tenant_id(),
   ARRAY(SELECT unnest(r.org_ids) FROM user_roles r WHERE r.tenant_id=app_tenant_id() AND r.user_id=app_user_id() AND r.role='hr' AND r.scope='orgs'),app_today()))
  AND (SELECT f.text_value FROM org_facts f WHERE f.tenant_id=app_tenant_id() AND f.org_id=s.org_id AND f.active AND f.dimension='existence' AND f.effective_from<=app_today()
   AND (f.effective_to IS NULL OR f.effective_to>=app_today()) ORDER BY f.effective_from DESC,f.created_at DESC LIMIT 1)='open'
 )))
$$;
--> statement-breakpoint
ALTER TABLE hr_certificate_issuer_versions ADD CONSTRAINT hr_certificate_issuer_actor FOREIGN KEY(tenant_id,changed_by) REFERENCES users(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_certificate_issuer ADD CONSTRAINT hr_certificate_issuer_current FOREIGN KEY(tenant_id,version) REFERENCES hr_certificate_issuer_versions(tenant_id,version);
--> statement-breakpoint
ALTER TABLE hr_certificates ADD CONSTRAINT hr_certificate_employee FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_certificates ADD CONSTRAINT hr_certificate_actor FOREIGN KEY(tenant_id,issued_by) REFERENCES users(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_certificates ADD CONSTRAINT hr_certificate_revoker FOREIGN KEY(tenant_id,revoked_by) REFERENCES users(tenant_id,id);
--> statement-breakpoint
ALTER TABLE hr_certificates ADD CONSTRAINT hr_certificate_issuer_version FOREIGN KEY(tenant_id,issuer_version) REFERENCES hr_certificate_issuer_versions(tenant_id,version);
--> statement-breakpoint
ALTER TABLE hr_certificates ADD CONSTRAINT hr_certificate_hashes CHECK (verification_hash ~ '^[0-9a-f]{64}$' AND pdf_hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE hr_certificates ADD CONSTRAINT hr_certificate_revocation CHECK ((status='issued' AND revoked_by IS NULL AND revoked_at IS NULL AND revocation IS NULL) OR (status='revoked' AND revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND revocation IS NOT NULL));
--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['hr_certificate_issuer','hr_certificate_issuer_versions','hr_certificates'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON %I FROM app_user',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id=app_tenant_id()) WITH CHECK (tenant_id=app_tenant_id())',t);
  EXECUTE format('CREATE POLICY actor_required ON %I AS RESTRICTIVE USING ((SELECT app_record_actor())) WITH CHECK ((SELECT app_record_actor()))',t);
 END LOOP;
END $$;
--> statement-breakpoint
GRANT SELECT,INSERT ON hr_certificate_issuer_versions TO app_user;
--> statement-breakpoint
GRANT UPDATE(sealed) ON hr_certificate_issuer_versions TO app_user;
--> statement-breakpoint
CREATE POLICY issuer_read ON hr_certificate_issuer_versions AS RESTRICTIVE FOR SELECT USING (app_is_system() OR app_has_role('hr',true));
--> statement-breakpoint
CREATE POLICY issuer_write ON hr_certificate_issuer_versions AS RESTRICTIVE FOR INSERT WITH CHECK ((app_is_system() OR app_has_role('hr',true)) AND changed_by=app_user_id());
--> statement-breakpoint
CREATE POLICY issuer_rotate ON hr_certificate_issuer_versions AS RESTRICTIVE FOR UPDATE USING (app_is_system()) WITH CHECK (app_is_system());
--> statement-breakpoint
GRANT SELECT,INSERT ON hr_certificate_issuer TO app_user;
--> statement-breakpoint
GRANT UPDATE(version) ON hr_certificate_issuer TO app_user;
--> statement-breakpoint
CREATE POLICY issuer_pointer_read ON hr_certificate_issuer AS RESTRICTIVE FOR SELECT USING (true);
--> statement-breakpoint
CREATE POLICY issuer_pointer_insert ON hr_certificate_issuer AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_system() OR app_has_role('hr',true));
--> statement-breakpoint
CREATE POLICY issuer_pointer_update ON hr_certificate_issuer AS RESTRICTIVE FOR UPDATE USING (app_is_system() OR app_has_role('hr',true)) WITH CHECK (app_is_system() OR app_has_role('hr',true));
--> statement-breakpoint
GRANT SELECT,INSERT ON hr_certificates TO app_user;
--> statement-breakpoint
GRANT UPDATE(status,revoked_by,revoked_at,revocation,sealed) ON hr_certificates TO app_user;
--> statement-breakpoint
CREATE POLICY certificate_read ON hr_certificates AS RESTRICTIVE FOR SELECT USING (app_certificate_hr(employee_id) OR app_record_self(employee_id));
--> statement-breakpoint
CREATE POLICY certificate_insert ON hr_certificates AS RESTRICTIVE FOR INSERT WITH CHECK (issued_by=app_user_id() AND status='issued' AND (app_certificate_hr(employee_id) OR app_record_self(employee_id)) AND app_certificate_date(employee_id) IS NOT NULL);
--> statement-breakpoint
CREATE POLICY certificate_update ON hr_certificates AS RESTRICTIVE FOR UPDATE USING (app_certificate_hr(employee_id)) WITH CHECK (app_certificate_hr(employee_id));
--> statement-breakpoint
CREATE FUNCTION guard_certificate_update() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF app_is_system() THEN RETURN NEW; END IF;
 IF OLD.status<>'issued' OR NEW.status<>'revoked' OR NEW.sealed IS DISTINCT FROM OLD.sealed OR NEW.revoked_by IS DISTINCT FROM app_user_id()
  OR NOT app_certificate_hr(OLD.employee_id) OR NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id=OLD.tenant_id AND a.action='certificate.revoke' AND a.target_id=OLD.id AND NOT txid_visible_in_snapshot(a.xmin::text::bigint,txid_current_snapshot())) THEN
  RAISE EXCEPTION 'Invalid certificate transition';
 END IF; RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER hr_certificate_guard BEFORE UPDATE ON hr_certificates FOR EACH ROW EXECUTE FUNCTION guard_certificate_update();
--> statement-breakpoint
-- 대상 검색은 현재 조직 기준 employees RLS와 교집합하지 않고 마지막 재직일의 증명서 범위로 제한한다.
CREATE FUNCTION app_certificate_targets(p_query text,p_limit integer,p_offset integer)
 RETURNS TABLE(id uuid,name text,emp_no text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT e.id,e.name,e.emp_no FROM employees e
 WHERE e.tenant_id=app_tenant_id() AND app_record_actor() AND app_has_role('hr')
  AND e.registered AND app_certificate_date(e.id) IS NOT NULL AND app_certificate_hr(e.id)
  AND length(p_query)<=100 AND p_offset BETWEEN 0 AND 500000
  AND (position(p_query in e.name)>0 OR position(p_query in e.emp_no)>0)
 ORDER BY e.emp_no,e.id LIMIT least(greatest(p_limit,0),51) OFFSET greatest(p_offset,0)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_certificate_targets(text,integer,integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_certificate_targets(text,integer,integer) TO app_user;
--> statement-breakpoint
-- 외부 확인 전용. 개인정보/암호문/PDF를 반환하지 않으며 앱 사용자에게 직접 실행권한을 주지 않는다.
ALTER TABLE hr_certificate_rate_limits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON hr_certificate_rate_limits FROM app_user;
--> statement-breakpoint
CREATE FUNCTION app_verify_certificate(p_hash text,p_ip text,p_digest text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
 DECLARE n timestamptz:=clock_timestamp(); k text; c int; limits int[]:=ARRAY[10,100,5]; keys text[]; i int; blocked boolean:=false; result jsonb;
 BEGIN
  IF p_hash !~ '^[0-9a-f]{64}$' OR p_ip !~ '^[0-9a-f]{64}$' OR (p_digest IS NOT NULL AND p_digest !~ '^[0-9a-f]{64}$') THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('certificate.verify',0));
  DELETE FROM hr_certificate_rate_limits WHERE expires_at<n;
  keys:=ARRAY['ip-minute:'||p_ip||':'||floor(extract(epoch FROM n)/60)::text,'ip-day:'||p_ip||':'||floor(extract(epoch FROM n)/86400)::text,'number:'||p_hash||':'||floor(extract(epoch FROM n)/60)::text];
  FOR i IN 1..3 LOOP
   k:=keys[i];
   INSERT INTO hr_certificate_rate_limits(key,count,expires_at) VALUES(k,1,n+interval '48 hours') ON CONFLICT(key) DO UPDATE SET count=least(hr_certificate_rate_limits.count+1,1000000) RETURNING count INTO c;
   IF c>limits[i] THEN blocked:=true; END IF;
  END LOOP;
  IF blocked THEN RETURN jsonb_build_object('limited',true); END IF;
  SELECT jsonb_build_object('issuer',d.public_issuer,'kind',d.kind,'issuedOn',d.issued_on,'status',d.status,'matches',CASE WHEN p_digest IS NULL THEN NULL ELSE d.pdf_hash=p_digest END)
   INTO result FROM hr_certificates d WHERE d.verification_hash=p_hash;
  RETURN result;
 END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_verify_certificate(text,text,text) FROM PUBLIC,app_user;
