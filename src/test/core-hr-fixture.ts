import type { Db } from "@/db/client";
import {
  addHire,
  confirmChange,
  createChange,
  createCode,
  createTenant,
  flattenOrgChart,
  type HireInput,
  type OrgNode,
  type Tx,
  withTenant,
} from "@/modules/core-hr";

// 시나리오 테스트용 회사. 테스트마다 새 고객사를 만들어 서로 영향을 주지 않는다.
export async function setupCompany(db: Db, name = "회사", opts: { timezone?: string } = {}) {
  const { tenantId, rootOrgId } = await createTenant(db, { name, timezone: opts.timezone });
  const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(db, tenantId, fn);
  const codes = await run(async (tx) => ({
    division: await createCode(tx, { kind: "org_unit", code: "DIV", name: "본부" }),
    office: await createCode(tx, { kind: "org_unit", code: "OFC", name: "실" }),
    team: await createCode(tx, { kind: "org_unit", code: "TEAM", name: "팀" }),
    staff: await createCode(tx, { kind: "grade", code: "G1", name: "사원" }),
    senior: await createCode(tx, { kind: "grade", code: "G2", name: "대리" }),
    manager: await createCode(tx, { kind: "grade", code: "G3", name: "과장" }),
    teamLead: await createCode(tx, { kind: "duty", code: "LEAD", name: "팀장", isLeader: true }),
    officeHead: await createCode(tx, { kind: "duty", code: "OFC", name: "실장", isLeader: true }),
    regular: await createCode(tx, { kind: "employment_type", code: "REG", name: "정규직" }),
  }));
  return { tenantId, rootOrgId, run, codes };
}

// 건을 만들고 항목을 담아 바로 확정한다.
export async function approved<T>(
  tx: Tx,
  effectiveDate: string,
  build: (changeId: string) => Promise<T>,
  kind: "hire" | "personnel" | "org" | "batch" = "batch",
) {
  const changeId = await createChange(tx, { kind, effectiveDate });
  const result = await build(changeId);
  await confirmChange(tx, changeId);
  return { changeId, result };
}

let seq = 0;
export async function hire(
  tx: Tx,
  effectiveDate: string,
  input: Omit<HireInput, "empNo"> & { empNo?: string },
) {
  seq += 1;
  const { result } = await approved(
    tx,
    effectiveDate,
    (changeId) => addHire(tx, changeId, { empNo: `T${seq}`, ...input }),
    "hire",
  );
  return result;
}

export function findNode(chart: OrgNode, name: string) {
  return flattenOrgChart(chart).find((n) => n.name === name);
}
