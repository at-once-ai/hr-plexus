-- PRD14.12 D7/D8: 테스트 크레딧 기반. 공급자 호출/원문을 저장하지 않는다.
CREATE TABLE helpdesk_credit_months (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 month date NOT NULL CHECK (extract(day FROM month)=1),
 monthly_limit integer NOT NULL DEFAULT 1000 CHECK (monthly_limit BETWEEN 0 AND 1000),
 revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
 PRIMARY KEY(tenant_id,month)
);
--> statement-breakpoint
CREATE TABLE helpdesk_credit_grants (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 month date NOT NULL CHECK (extract(day FROM month)=1),
 amount integer NOT NULL CHECK (amount BETWEEN 1 AND 1000000),
 mode text NOT NULL CHECK (mode IN ('prepaid','postpaid')),
 basis text NOT NULL CHECK (char_length(basis) BETWEEN 1 AND 2000),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,month) REFERENCES helpdesk_credit_months(tenant_id,month)
);
--> statement-breakpoint
CREATE INDEX helpdesk_credit_grants_month ON helpdesk_credit_grants(tenant_id,month);
--> statement-breakpoint
CREATE TABLE helpdesk_credit_requests (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 user_id uuid NOT NULL,
 month date NOT NULL CHECK (extract(day FROM month)=1),
 fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
 state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','calling','unknown','used','released')),
 usage_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((state='used')=(usage_id IS NOT NULL)),
 FOREIGN KEY(tenant_id,user_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,month) REFERENCES helpdesk_credit_months(tenant_id,month),
 FOREIGN KEY(usage_id) REFERENCES credit_usages(id) DEFERRABLE INITIALLY DEFERRED
);
--> statement-breakpoint
CREATE UNIQUE INDEX helpdesk_credit_requests_tenant_id ON helpdesk_credit_requests(tenant_id,id);
--> statement-breakpoint
CREATE UNIQUE INDEX helpdesk_credit_requests_usage ON helpdesk_credit_requests(usage_id);
--> statement-breakpoint
CREATE INDEX helpdesk_credit_requests_month ON helpdesk_credit_requests(tenant_id,month,state);
--> statement-breakpoint
CREATE INDEX helpdesk_credit_requests_actor ON helpdesk_credit_requests(tenant_id,user_id,created_at);
--> statement-breakpoint
CREATE INDEX helpdesk_credit_requests_created ON helpdesk_credit_requests(created_at);
--> statement-breakpoint
CREATE TABLE helpdesk_credit_alerts (
 tenant_id uuid NOT NULL DEFAULT app_tenant_id() REFERENCES tenants(id),
 month date NOT NULL CHECK (extract(day FROM month)=1),
 stage integer NOT NULL CHECK (stage IN (80,100)),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,month,stage),
 FOREIGN KEY(tenant_id,month) REFERENCES helpdesk_credit_months(tenant_id,month)
);
--> statement-breakpoint
CREATE TABLE helpdesk_credit_budget (
 id integer PRIMARY KEY CHECK (id=1),
 daily_limit integer NOT NULL DEFAULT 0 CHECK (daily_limit BETWEEN 0 AND 100000),
 revision integer NOT NULL DEFAULT 0 CHECK (revision>=0)
);
--> statement-breakpoint
INSERT INTO helpdesk_credit_budget(id) VALUES(1);
--> statement-breakpoint
CREATE FUNCTION helpdesk_lock_credits() RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(public.app_tenant_id()::text||':core-hr',0));
 PERFORM pg_advisory_xact_lock(hashtextextended(public.app_tenant_id()::text||':credits',0));
END $$;
--> statement-breakpoint
CREATE FUNCTION helpdesk_credit_totals_internal(p_month date)
RETURNS TABLE(used bigint,held bigint,extra bigint,cap bigint,revision integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NOT (public.app_helpdesk_actor() OR (public.app_actor_ok() AND public.app_is_system())) THEN
  RAISE EXCEPTION 'Helpdesk credits unavailable' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT
  coalesce((SELECT sum(u.credits) FROM public.credit_usages u WHERE u.tenant_id=public.app_tenant_id() AND u.module='hr_ops' AND u.billing_month=p_month),0),
  (SELECT count(*) FROM public.helpdesk_credit_requests r WHERE r.tenant_id=public.app_tenant_id() AND r.month=p_month AND r.state IN ('reserved','calling','unknown')),
  coalesce((SELECT sum(g.amount) FROM public.helpdesk_credit_grants g WHERE g.tenant_id=public.app_tenant_id() AND g.month=p_month),0),
  coalesce((SELECT m.monthly_limit FROM public.helpdesk_credit_months m WHERE m.tenant_id=public.app_tenant_id() AND m.month=p_month),1000)::bigint,
  coalesce((SELECT m.revision FROM public.helpdesk_credit_months m WHERE m.tenant_id=public.app_tenant_id() AND m.month=p_month),0);
END $$;
--> statement-breakpoint
-- 일반 사용자에게는 집계/알림 생성 경로를 공개하지 않는다. 내부 트리거만 전체 합계를 읽는다.
CREATE FUNCTION helpdesk_credit_totals(p_month date)
RETURNS TABLE(used bigint,held bigint,extra bigint,cap bigint,revision integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NOT (public.app_is_system() OR public.app_has_role('sysadmin')) THEN
  RAISE EXCEPTION 'Credit administrator required' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT * FROM public.helpdesk_credit_totals_internal(p_month);
END $$;
--> statement-breakpoint
ALTER TABLE helpdesk_credit_months ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_credit_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_credit_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_credit_alerts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE helpdesk_credit_budget ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_credit_months USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_credit_months AS RESTRICTIVE USING(app_helpdesk_actor()) WITH CHECK(app_helpdesk_actor());
--> statement-breakpoint
CREATE POLICY limit_write ON helpdesk_credit_months AS RESTRICTIVE FOR UPDATE USING(app_is_system() OR app_has_role('sysadmin')) WITH CHECK(app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY admin_read ON helpdesk_credit_months AS RESTRICTIVE FOR SELECT USING(app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_credit_grants USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_credit_grants AS RESTRICTIVE USING(app_helpdesk_actor()) WITH CHECK(app_helpdesk_actor());
--> statement-breakpoint
CREATE POLICY admin_read ON helpdesk_credit_grants AS RESTRICTIVE FOR SELECT USING(app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY system_write ON helpdesk_credit_grants AS RESTRICTIVE FOR INSERT WITH CHECK(app_is_system());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_credit_requests USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_credit_requests AS RESTRICTIVE USING(app_helpdesk_actor()) WITH CHECK(app_helpdesk_actor());
--> statement-breakpoint
CREATE POLICY own_request ON helpdesk_credit_requests AS RESTRICTIVE USING(app_is_system() OR user_id=app_user_id()) WITH CHECK(app_is_system() OR user_id=app_user_id());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON helpdesk_credit_alerts USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
--> statement-breakpoint
CREATE POLICY actor_required ON helpdesk_credit_alerts AS RESTRICTIVE USING(app_helpdesk_actor()) WITH CHECK(app_helpdesk_actor());
--> statement-breakpoint
CREATE POLICY admin_read ON helpdesk_credit_alerts AS RESTRICTIVE FOR SELECT USING(app_is_system() OR app_has_role('sysadmin'));
--> statement-breakpoint
CREATE POLICY system_only ON helpdesk_credit_budget USING(app_is_system() AND app_actor_ok()) WITH CHECK(app_is_system() AND app_actor_ok());
--> statement-breakpoint
REVOKE ALL ON helpdesk_credit_months,helpdesk_credit_grants,helpdesk_credit_requests,helpdesk_credit_alerts,helpdesk_credit_budget FROM PUBLIC,app_user,operator_auth;
--> statement-breakpoint
GRANT SELECT,INSERT ON helpdesk_credit_months,helpdesk_credit_grants,helpdesk_credit_requests TO app_user;
--> statement-breakpoint
GRANT SELECT ON helpdesk_credit_alerts TO app_user;
--> statement-breakpoint
GRANT UPDATE(monthly_limit,revision) ON helpdesk_credit_months TO app_user;
--> statement-breakpoint
GRANT UPDATE(state,usage_id,updated_at) ON helpdesk_credit_requests TO app_user;
--> statement-breakpoint
GRANT SELECT,UPDATE ON helpdesk_credit_budget TO app_user;
--> statement-breakpoint
CREATE FUNCTION helpdesk_credit_request_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b record; daily_max integer; n bigint;
BEGIN
 PERFORM public.helpdesk_lock_credits();
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'reserved' OR NEW.user_id IS DISTINCT FROM public.app_user_id()
   OR NEW.month<>date_trunc('month',public.app_today())::date THEN
   RAISE EXCEPTION 'Invalid helpdesk reservation' USING ERRCODE='23514';
  END IF;
  SELECT * INTO b FROM public.helpdesk_credit_totals_internal(NEW.month);
  IF b.used+b.held+1>b.cap+b.extra THEN RAISE EXCEPTION 'Helpdesk credit limit' USING ERRCODE='23514'; END IF;
  IF (SELECT count(*) FROM public.helpdesk_credit_requests r WHERE r.tenant_id=NEW.tenant_id AND r.state IN ('reserved','calling','unknown'))>=4
   OR EXISTS(SELECT 1 FROM public.helpdesk_credit_requests r WHERE r.tenant_id=NEW.tenant_id AND r.user_id=NEW.user_id AND r.state IN ('reserved','calling','unknown')) THEN
   RAISE EXCEPTION 'Helpdesk concurrency limit' USING ERRCODE='23514';
  END IF;
  NEW.created_at:=clock_timestamp(); NEW.updated_at:=NEW.created_at;
  IF (SELECT count(*) FROM public.helpdesk_credit_requests r WHERE r.tenant_id=NEW.tenant_id AND r.created_at>NEW.created_at-interval '1 minute')>=60
   OR (SELECT count(*) FROM public.helpdesk_credit_requests r WHERE r.tenant_id=NEW.tenant_id AND r.user_id=NEW.user_id AND r.created_at>NEW.created_at-interval '1 minute')>=10 THEN
   RAISE EXCEPTION 'Helpdesk rate limit' USING ERRCODE='23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('helpdesk:global-budget',0));
  SELECT daily_limit INTO daily_max FROM public.helpdesk_credit_budget WHERE id=1;
  SELECT count(*) INTO n FROM public.helpdesk_credit_requests r WHERE r.created_at>=date_trunc('day',NEW.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  IF daily_max IS NULL OR n>=daily_max THEN RAISE EXCEPTION 'Helpdesk global budget limit' USING ERRCODE='23514'; END IF;
 ELSE
  IF (to_jsonb(NEW)-ARRAY['state','usage_id','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','usage_id','updated_at']) THEN
   RAISE EXCEPTION 'Helpdesk request immutable' USING ERRCODE='23514';
  END IF;
  IF NOT ((OLD.state='reserved' AND NEW.state IN ('calling','released'))
    OR (OLD.state='calling' AND NEW.state IN ('used','released','unknown'))
    OR (OLD.state='unknown' AND NEW.state='released' AND public.app_is_system())) THEN
   RAISE EXCEPTION 'Invalid helpdesk request transition' USING ERRCODE='23514';
  END IF;
  IF NEW.state='used' AND (NOT public.app_helpdesk_actor() OR public.app_is_system()
    OR NEW.month<>date_trunc('month',public.app_today())::date) THEN
   RAISE EXCEPTION 'Helpdesk completion no longer allowed' USING ERRCODE='23514';
  END IF;
  NEW.updated_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER helpdesk_credit_request_guard BEFORE INSERT OR UPDATE ON helpdesk_credit_requests FOR EACH ROW EXECUTE FUNCTION helpdesk_credit_request_guard();
--> statement-breakpoint
CREATE FUNCTION helpdesk_credit_used_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NEW.state='used' AND NOT EXISTS(SELECT 1 FROM public.credit_usages u WHERE u.id=NEW.usage_id
  AND u.tenant_id=NEW.tenant_id AND u.user_id=NEW.user_id AND u.billing_month=NEW.month
  AND u.kind='use' AND u.module='hr_ops' AND u.feature='helpdesk.answer' AND u.credits=1) THEN
  RAISE EXCEPTION 'Helpdesk usage mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER helpdesk_credit_used_guard AFTER INSERT OR UPDATE ON helpdesk_credit_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION helpdesk_credit_used_guard();
--> statement-breakpoint
CREATE FUNCTION helpdesk_credit_month_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE b record; BEGIN
 PERFORM public.helpdesk_lock_credits();
 IF NEW.month<>date_trunc('month',public.app_today())::date THEN RAISE EXCEPTION 'Helpdesk month mismatch' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.monthly_limit<>1000 OR NEW.revision<>0 THEN RAISE EXCEPTION 'Invalid initial credit limit' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.revision<>OLD.revision+1 THEN RAISE EXCEPTION 'Credit revision mismatch' USING ERRCODE='23514'; END IF;
  SELECT * INTO b FROM public.helpdesk_credit_totals_internal(NEW.month);
  IF b.used+b.held>NEW.monthly_limit+b.extra THEN RAISE EXCEPTION 'Credit limit below commitments' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER helpdesk_credit_month_guard BEFORE INSERT OR UPDATE ON helpdesk_credit_months FOR EACH ROW EXECUTE FUNCTION helpdesk_credit_month_guard();
--> statement-breakpoint
-- 기존 원장과 정정 의미는 유지. 새 월 예산을 사용하기 시작한 고객사/월만 초과 사용을 거부한다.
CREATE FUNCTION helpdesk_credit_usage_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE b record; BEGIN
 IF NEW.module='hr_ops' THEN
  PERFORM public.helpdesk_lock_credits();
  IF NEW.kind='use' AND NEW.feature='helpdesk.answer' AND NOT EXISTS(
   SELECT 1 FROM public.helpdesk_credit_requests r WHERE r.usage_id=NEW.id AND r.state='used'
    AND r.tenant_id=NEW.tenant_id AND r.user_id=NEW.user_id AND r.month=NEW.billing_month AND NEW.credits=1
  ) THEN RAISE EXCEPTION 'Helpdesk reservation required' USING ERRCODE='23514'; END IF;
  IF NEW.kind='use' AND EXISTS(SELECT 1 FROM public.helpdesk_credit_months m WHERE m.tenant_id=NEW.tenant_id AND m.month=NEW.billing_month) THEN
   SELECT * INTO b FROM public.helpdesk_credit_totals_internal(NEW.billing_month);
   IF b.used+b.held+NEW.credits>b.cap+b.extra THEN RAISE EXCEPTION 'Helpdesk credit limit' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER helpdesk_credit_usage_guard BEFORE INSERT ON credit_usages FOR EACH ROW EXECUTE FUNCTION helpdesk_credit_usage_guard();
--> statement-breakpoint
CREATE FUNCTION helpdesk_credit_alert_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE m date; b record; capacity bigint; BEGIN
 m:=CASE WHEN TG_TABLE_NAME='credit_usages' THEN (to_jsonb(NEW)->>'billing_month')::date ELSE (to_jsonb(NEW)->>'month')::date END;
 IF TG_TABLE_NAME='credit_usages' AND to_jsonb(NEW)->>'module'<>'hr_ops' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.helpdesk_credit_months x WHERE x.tenant_id=NEW.tenant_id AND x.month=m) THEN RETURN NEW; END IF;
 PERFORM public.helpdesk_lock_credits();
 SELECT * INTO b FROM public.helpdesk_credit_totals_internal(m);
 capacity:=b.cap+b.extra;
 IF capacity>0 THEN
  INSERT INTO public.helpdesk_credit_alerts(tenant_id,month,stage)
   SELECT NEW.tenant_id,m,s FROM (VALUES(80),(100)) stages(s)
   WHERE (b.used+b.held)*100>=capacity*s
   ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER helpdesk_credit_alerts_request AFTER INSERT OR UPDATE ON helpdesk_credit_requests FOR EACH ROW EXECUTE FUNCTION helpdesk_credit_alert_trigger();
--> statement-breakpoint
CREATE TRIGGER helpdesk_credit_alerts_month AFTER INSERT OR UPDATE ON helpdesk_credit_months FOR EACH ROW EXECUTE FUNCTION helpdesk_credit_alert_trigger();
--> statement-breakpoint
CREATE TRIGGER helpdesk_credit_alerts_usage AFTER INSERT ON credit_usages FOR EACH ROW EXECUTE FUNCTION helpdesk_credit_alert_trigger();
--> statement-breakpoint
REVOKE ALL ON FUNCTION helpdesk_lock_credits(),helpdesk_credit_totals(date),helpdesk_credit_totals_internal(date),helpdesk_credit_request_guard(),helpdesk_credit_used_guard(),helpdesk_credit_month_guard(),helpdesk_credit_usage_guard(),helpdesk_credit_alert_trigger() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION helpdesk_credit_totals_internal(date),helpdesk_credit_alert_trigger() FROM app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION helpdesk_lock_credits(),helpdesk_credit_totals(date) TO app_user;
--> statement-breakpoint
GRANT SELECT(tenant_id) ON helpdesk_credit_months,helpdesk_credit_grants,helpdesk_credit_requests,helpdesk_credit_alerts TO operator_archive_check_owner;
