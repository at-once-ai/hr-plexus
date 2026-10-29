import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { changes, organizations, orgFacts, tenants } from "./schema";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// 고객사를 지정하는 유일한 통로(PRD 14.4-8). 트랜잭션 안에서 고객사 ID를 지정하고
// 앱 전용 역할로 바꿔 RLS가 적용되게 한다. 0-3에서 로그인 사용자 정보를 여기에 더한다.
export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    await tx.execute(sql`set local role app_user`);
    return fn(tx);
  });
}

// 처음부터 존재한 것으로 보는 날짜. 최상위 조직("회사")의 시작일로 쓴다.
export const BEGINNING = "1900-01-01";

// 고객사를 만들고 최상위 조직 "회사"를 함께 만든다(PRD 14.4-9).
export async function createTenant(db: Db, input: { name: string; timezone?: string }) {
  const [tenant] = await db
    .insert(tenants)
    .values({ name: input.name, timezone: input.timezone })
    .returning({ id: tenants.id });

  const rootOrgId = await withTenant(db, tenant.id, async (tx) => {
    const [change] = await tx
      .insert(changes)
      .values({ kind: "system", status: "confirmed", effectiveDate: BEGINNING, title: "회사 생성" })
      .returning({ id: changes.id });
    const [root] = await tx
      .insert(organizations)
      .values({ isRoot: true })
      .returning({ id: organizations.id });
    const base = { orgId: root.id, changeId: change.id, effectiveFrom: BEGINNING, active: true };
    await tx.insert(orgFacts).values([
      { ...base, dimension: "existence", textValue: "open" },
      { ...base, dimension: "name", textValue: input.name },
      { ...base, dimension: "kind", textValue: "regular" },
    ]);
    return root.id;
  });

  return { tenantId: tenant.id, rootOrgId };
}

export async function getTenant(tx: Tx) {
  const [tenant] = await tx.select().from(tenants);
  return tenant;
}
