import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { asSystem, hasPermission } from "@/modules/auth";
import { changes } from "./schema";

// 목록·상세·사원 이력에서 같은 공개 범위를 사용한다.
export async function changeScope(tx: Tx, id?: string) {
  if (await hasPermission(tx, "hr.all"))
    return { allowed: sql`true`, mixed: new Set<string>(), all: true };
  const visible = await tx.execute(sql`select app_visible_employees() as ids`);
  const ids = (visible.rows[0] as { ids: string[] }).ids;
  const counts = await asSystem(tx, () =>
    tx.execute(sql`
    with visible as (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid as id)
    select c.id,
      count(f.id) filter (where v.id is not null)::int as shown,
      count(f.id) filter (where v.id is null)::int as hidden,
      exists(select 1 from org_facts o where o.change_id = c.id) as orgs,
      (c.status = 'pending' and c.created_by = app_user_id()) as own
    from changes c left join emp_facts f on f.change_id = c.id
    left join visible v on v.id = f.employee_id
    where ${id ? sql`c.id = ${id}` : sql`true`}
    group by c.id
  `),
  );
  const rows = counts.rows as {
    id: string;
    shown: number;
    hidden: number;
    orgs: boolean;
    own: boolean;
  }[];
  const allowed = rows.filter((r) => r.shown > 0 || (r.own && !r.hidden && !r.orgs));
  return {
    allowed: sql`${changes.id} in (select jsonb_array_elements_text(${JSON.stringify(allowed.map((r) => r.id))}::jsonb)::uuid)`,
    mixed: new Set(allowed.filter((r) => r.hidden || r.orgs).map((r) => r.id)),
    all: false,
  };
}
