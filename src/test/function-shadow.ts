import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { withContext } from "@/modules/auth";
import { createChange } from "@/modules/core-hr";
import type { setupAuthCompany } from "./auth-fixture";
import { TODAY } from "./auth-fixture";

type Company = Awaited<ReturnType<typeof setupAuthCompany>>;

// 앱 DB 역할이 직접 SQL로 임시 표를 만들었을 때 DB 함수가 무엇을 보는지 돌려준다.
export async function shadowedResults(db: Db, c: Company) {
  const as = <T>(user: string, fn: (tx: Tx) => Promise<T>) =>
    withContext(db, c.tenantId, { kind: "user", userId: user }, fn, { today: TODAY });
  const one = async <T>(tx: Tx, query: ReturnType<typeof sql>) =>
    (await tx.execute(query)).rows[0] as T;

  // 일반 직원이 가짜 역할 표로 전사HR을 자처한다.
  const role = await as(c.users.a1, async (tx) => {
    await tx.execute(
      sql`create temp table user_roles on commit drop as select * from public.user_roles with no data`,
    );
    await tx.execute(
      sql`insert into pg_temp.user_roles (tenant_id,user_id,role,scope,org_ids) values (${c.tenantId}::uuid,${c.users.a1}::uuid,'hr','all','{}')`,
    );
    const result = await one<{ hr: boolean }>(tx, sql`select app_has_role('hr',true) as hr`);
    // 바깥 트랜잭션 안에서 부를 때도 다음 단계에 가짜 표를 남기지 않는다.
    await tx.execute(sql`drop table pg_temp.user_roles`);
    return result;
  });
  // 빈 인사 상태 표로 본인의 현재 상태를 지운다.
  const state = await as(c.users.a1, async (tx) => {
    await tx.execute(
      sql`create temp table emp_facts on commit drop as select * from public.emp_facts with no data`,
    );
    const result = await one<{ facts: number }>(
      tx,
      sql`select count(*)::int as facts from app_emp_state(${c.tenantId}::uuid,${TODAY}::date,${c.people.a1}::uuid)`,
    );
    await tx.execute(sql`drop table pg_temp.emp_facts`);
    return result;
  });
  // 가짜 감사 표로 발령 생성 기록을 빼돌린다.
  const audit = await as(c.users.hrAll, async (tx) => {
    await tx.execute(
      sql`create temp table audit_logs on commit drop as select * from public.audit_logs with no data`,
    );
    const id = await createChange(tx, { kind: "personnel", effectiveDate: TODAY });
    const { stolen } = await one<{ stolen: number }>(
      tx,
      sql`select count(*)::int as stolen from pg_temp.audit_logs where target_id=${id}::uuid`,
    );
    await tx.execute(sql`drop table pg_temp.audit_logs`);
    return { stolen, changeId: id };
  });
  return { hr: role.hr, facts: state.facts, stolen: audit.stolen, changeId: audit.changeId };
}

// 트리거가 아예 돌지 않아 빼돌린 기록이 0건인 경우와 구분한다. DB 소유자 연결에서만 부른다.
export async function recordedChanges(db: Db, changeId: string) {
  const { rows } = await db.execute(
    sql`select count(*)::int as n from public.audit_logs where target_id=${changeId}::uuid and action='change.create'`,
  );
  return (rows[0] as { n: number }).n;
}

export async function appCanCreateInPublic(db: Db) {
  const { rows } = await db.execute(
    sql`select has_schema_privilege('app_user','public','CREATE') as allowed`,
  );
  return (rows[0] as { allowed: boolean }).allowed;
}

// 새 함수에서 검색순서를 빠뜨리면 바로 드러나도록 전체 목록을 검사한다.
export async function functionSearchPaths(db: Db) {
  const { rows } = await db.execute(sql`
    select p.oid::regprocedure::text as fn, p.prosecdef as definer
    from pg_proc p
    where p.pronamespace='public'::regnamespace
      and not exists(select 1 from unnest(p.proconfig) v where v in ('search_path=pg_catalog, public, pg_temp','search_path=public, pg_temp'))
    order by 1`);
  const unsafe = rows as { fn: string; definer: boolean }[];
  return {
    definers: unsafe.filter((r) => r.definer).map((r) => r.fn),
    invokers: unsafe.filter((r) => !r.definer).map((r) => r.fn),
  };
}

// 표를 읽지 않거나 본문에서 public.으로 고정한 호출자 권한 함수만 예외다.
export const PLAIN_FUNCTIONS = [
  "app_emp_state(uuid,date,uuid)",
  "app_is_system()",
  "app_leader_orgs(uuid,uuid,date)",
  "app_org_parent(uuid,date)",
  "app_subtree(uuid,uuid[],date)",
  "app_tenant_id()",
  "app_user_id()",
];
