-- 임시 표가 실제 표를 가려 권한 판정/감사를 속이지 못하도록 pg_temp를 검색순서 마지막에 둔다(PRD 14.4-13).
-- 함수 본문의 판정, 소유자, 실행 권한은 바꾸지 않는다.
ALTER FUNCTION public.app_actor_ok() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_certificate_date(uuid) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_certificate_hr(uuid) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_certificate_targets(text,integer,integer) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_delivery_list() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_directory(date) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_econtract_active_user(uuid) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_econtract_actor() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_econtract_hr(uuid) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_econtract_parties(uuid,uuid,uuid) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_employee_picker() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_has_role(text,boolean) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_module_subscribed(text,date) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_org_diagram_actor_allowed() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_org_diagram_counts(date) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_org_diagram_detail_allowed() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_org_diagram_people(date) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_record_actor() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_record_hr(uuid) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_record_self(uuid) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_scope_orgs() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_today() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_verify_certificate(text,text,text) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.app_visible_employees() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.auth_find_session(text) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.auth_find_user(text) SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.check_econtract_revision() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.check_econtract_write() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.guard_econtract_draft() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.audit_change() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.audit_correction() SET search_path=pg_catalog,public,pg_temp;
--> statement-breakpoint
-- 조회 함수는 호출 쿼리에 인라인될 수 있고 자주 호출되므로 SET 대신 표와 함수에 public.만 붙인다.
CREATE OR REPLACE FUNCTION public.app_emp_state(p_tenant uuid, p_date date, p_employee uuid DEFAULT NULL::uuid)
 RETURNS TABLE(employee_id uuid, dimension emp_dimension, text_value text, org_id uuid, code_id uuid)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT s.employee_id, s.dimension, s.text_value, s.org_id, s.code_id
  FROM (
    SELECT DISTINCT ON (f.employee_id, f.slot)
      f.employee_id, f.dimension, f.text_value, f.org_id, f.code_id, f.ended
    FROM public.emp_facts f
    WHERE f.tenant_id = p_tenant AND f.active
      AND f.effective_from <= p_date
      AND (f.effective_to IS NULL OR f.effective_to >= p_date)
      AND (p_employee IS NULL OR f.employee_id = p_employee)
    ORDER BY f.employee_id, f.slot, f.effective_from DESC, f.created_at DESC
  ) s
  WHERE NOT s.ended
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_org_parent(p_tenant uuid, p_date date)
 RETURNS TABLE(org_id uuid, parent_id uuid)
 LANGUAGE sql
 STABLE
AS $function$
  WITH latest AS (
    SELECT DISTINCT ON (f.org_id, f.dimension) f.org_id, f.dimension, f.text_value, f.ref_org_id
    FROM public.org_facts f
    WHERE f.tenant_id = p_tenant AND f.active
      AND f.dimension IN ('existence', 'parent')
      AND f.effective_from <= p_date
      AND (f.effective_to IS NULL OR f.effective_to >= p_date)
    ORDER BY f.org_id, f.dimension, f.effective_from DESC, f.created_at DESC
  )
  SELECT e.org_id, p.ref_org_id
  FROM latest e
  LEFT JOIN latest p ON p.org_id = e.org_id AND p.dimension = 'parent'
  WHERE e.dimension = 'existence' AND e.text_value = 'open'
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_subtree(p_tenant uuid, p_roots uuid[], p_date date)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
AS $function$
  WITH RECURSIVE o AS (SELECT * FROM public.app_org_parent(p_tenant, p_date)),
  t(id) AS (
    SELECT unnest(p_roots)
    UNION
    SELECT o.org_id FROM o JOIN t ON o.parent_id = t.id
  )
  SELECT coalesce(array_agg(id), '{}') FROM t
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_leader_orgs(p_tenant uuid, p_employee uuid, p_date date)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
AS $function$
  WITH s AS (SELECT * FROM public.app_emp_state(p_tenant, p_date, p_employee))
  SELECT coalesce(array_agg(DISTINCT x.org_id), '{}') FROM (
    SELECT o.org_id FROM s o
    JOIN s d ON d.dimension = 'duty'
    JOIN public.codes c ON c.id = d.code_id AND c.is_leader
    WHERE o.dimension = 'primary_org'
    UNION
    SELECT s.org_id FROM s JOIN public.codes c ON c.id = s.code_id AND c.is_leader
    WHERE s.dimension = 'concurrent'
  ) x
  WHERE EXISTS (SELECT 1 FROM s WHERE s.dimension = 'status' AND s.text_value IN ('active', 'leave'))
$function$;
