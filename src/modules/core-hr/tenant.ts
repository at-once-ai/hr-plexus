import type { Db, Tx } from "@/db/client";
import { withContext } from "@/modules/auth";
import { ROOT_ORG_CODE } from "./org-codes";
import { changes, organizations, orgFacts, tenants } from "./schema";

export type { Tx };

// 시스템 처리 문맥(효력일 반영, 샘플 생성, 데이터 이관 등). 고객사 안 전체를 본다.
// 로그인 사용자 문맥은 auth 모듈의 withUser·withSession을 쓴다(PRD 14.4-8, 14.4-10).
export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>) {
  return withContext(db, tenantId, { kind: "system" }, fn);
}

// 처음부터 존재한 것으로 보는 날짜. 최상위 조직("회사")의 시작일로 쓴다.
export const BEGINNING = "1900-01-01";

// 고객사를 만들고 최상위 조직 "회사"를 함께 만든다(PRD 14.4-9).
export async function createTenant(
  db: Db,
  input: { name: string; timezone?: string; directoryPublic?: boolean },
) {
  const [tenant] = await db
    .insert(tenants)
    .values({ name: input.name, timezone: input.timezone, directoryPublic: input.directoryPublic })
    .returning({ id: tenants.id });

  const rootOrgId = await withTenant(db, tenant.id, async (tx) => {
    const [change] = await tx
      .insert(changes)
      .values({ kind: "system", status: "confirmed", effectiveDate: BEGINNING, title: "회사 생성" })
      .returning({ id: changes.id });
    const [root] = await tx
      .insert(organizations)
      .values({ isRoot: true, code: ROOT_ORG_CODE })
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
