import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { recordView, scopeOrgIds, setAsOf } from "@/modules/auth";
import { listCodes } from "./codes";
import { loadOrgStates } from "./queries";

export type OrgDisplayPerson = {
  name: string;
  duty: string | null;
  concurrent: boolean;
  leader: boolean;
};

// 표시 전용 DTO: 사원 식별자·상태·휴직 인원 등은 담지 않는다.
export type OrgDisplayNode = {
  id: string;
  code: string;
  name: string;
  isRoot: boolean;
  kind: "regular" | "temporary";
  unit: string | null;
  headcount: number;
  totalHeadcount: number;
  people: OrgDisplayPerson[] | null;
  children: OrgDisplayNode[];
};

export async function orgDisplayAsOf(tx: Tx, date: string, requestedPeople = false) {
  await setAsOf(tx, date);
  try {
    const permission = await tx.execute(sql`select app_org_diagram_detail_allowed() as allowed`);
    const canShowPeople = (permission.rows[0] as { allowed: boolean }).allowed;
    const showPeople = requestedPeople && canShowPeople;
    const orgs = await loadOrgStates(tx, date);
    const counts = await tx.execute(sql`select * from app_org_diagram_counts(${date}::date)`);
    const byCount = new Map(
      (counts.rows as { org_id: string; headcount: number }[]).map((r) => [r.org_id, r.headcount]),
    );
    const codes = new Map((await listCodes(tx)).map((c) => [c.id, c]));
    const nodes = new Map<string, OrgDisplayNode>();
    for (const org of orgs.values()) {
      nodes.set(org.orgId, {
        id: org.orgId,
        code: org.code,
        name: org.name,
        isRoot: org.isRoot,
        kind: org.kind,
        unit: org.unitId ? (codes.get(org.unitId)?.name ?? null) : null,
        headcount: byCount.get(org.orgId) ?? 0,
        totalHeadcount: 0,
        people: showPeople ? [] : null,
        children: [],
      });
    }
    // 기본 버전에서는 구성원 이름 조회 자체를 하지 않는다. DB 함수도 현재 역할을 다시 검사한다.
    if (showPeople) {
      const people = await tx.execute(sql`select * from app_org_diagram_people(${date}::date)`);
      for (const row of people.rows as {
        org_id: string;
        name: string;
        duty_id: string | null;
        concurrent: boolean;
      }[]) {
        const duty = row.duty_id ? codes.get(row.duty_id) : undefined;
        nodes.get(row.org_id)?.people?.push({
          name: row.name,
          duty: duty?.name ?? null,
          concurrent: row.concurrent,
          leader: duty?.isLeader ?? false,
        });
      }
    }
    let root: OrgDisplayNode | undefined;
    for (const org of orgs.values()) {
      const node = nodes.get(org.orgId);
      if (!node) continue;
      node.people?.sort(
        (a, b) => Number(b.leader) - Number(a.leader) || a.name.localeCompare(b.name, "ko"),
      );
      if (org.isRoot) root = node;
      else if (org.parentId) nodes.get(org.parentId)?.children.push(node);
    }
    if (!root) throw new Error("조회 기준일의 최상위 조직이 없습니다.");
    const sum = (node: OrgDisplayNode): number => {
      node.children.sort((a, b) => a.name.localeCompare(b.name, "ko"));
      node.totalHeadcount =
        node.headcount + node.children.reduce((total, child) => total + sum(child), 0);
      return node.totalHeadcount;
    };
    sum(root);
    const scope = await scopeOrgIds(tx);
    const peopleOrgIds = [...nodes.keys()].filter((id) => scope === null || scope.includes(id));
    await recordView(tx, {
      action: "view.org_chart",
      asOf: date,
      detail: {
        view: showPeople ? "people" : "basic",
        detailDenied: requestedPeople && !canShowPeople,
      },
    });
    return { chart: root, canShowPeople, showPeople, peopleOrgIds };
  } finally {
    await setAsOf(tx, null);
  }
}

export function flattenOrgDisplay(root: OrgDisplayNode): OrgDisplayNode[] {
  return [root, ...root.children.flatMap(flattenOrgDisplay)];
}

// 조직도를 위에서 아래로 펼친 목록(같은 층은 이름순). 사원 정보는 담지 않는다.
export async function orgChartOrder(tx: Tx, date: string) {
  const orgs = await loadOrgStates(tx, date);
  const children = new Map<string, string[]>();
  const tops: string[] = [];
  const sorted = [...orgs.values()].sort((a, b) => a.name.localeCompare(b.name, "ko"));
  for (const org of sorted) {
    if (org.parentId && orgs.has(org.parentId)) {
      children.set(org.parentId, [...(children.get(org.parentId) ?? []), org.orgId]);
    } else tops.push(org.orgId);
  }
  const out: { id: string; name: string; depth: number }[] = [];
  const visit = (id: string, depth: number) => {
    out.push({ id, name: orgs.get(id)?.name ?? "", depth });
    for (const child of children.get(id) ?? []) visit(child, depth + 1);
  };
  for (const id of tops) visit(id, 0);
  return out;
}

// 조직별로 그 날짜에 없는지(폐지 확정·한시 조직 종료·아직 없음). 입력 순서대로 돌려준다.
export async function orgsClosedOn(tx: Tx, items: { orgId: string; date: string }[]) {
  if (items.length === 0) return [];
  const values = sql.join(
    items.map((i, n) => sql`(${n}::int, ${i.orgId}::uuid, ${i.date}::date)`),
    sql`, `,
  );
  const result = await tx.execute<{ n: number }>(sql`
    select v.n from (values ${values}) as v(n, org_id, day)
    where coalesce((
      select f.text_value from org_facts f
      where f.org_id = v.org_id and f.dimension = 'existence' and f.active
        and f.effective_from <= v.day and (f.effective_to is null or f.effective_to >= v.day)
      order by f.effective_from desc, f.created_at desc limit 1
    ), 'closed') <> 'open'`);
  const closed = new Set(result.rows.map((r) => r.n));
  return items.map((_, n) => closed.has(n));
}
