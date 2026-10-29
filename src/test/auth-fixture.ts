import type { Db, Tx } from "@/db/client";
import { assignRole, type ContextOptions, createUser, withUser } from "@/modules/auth";
import { addConcurrent, addOrgCreate, createCode } from "@/modules/core-hr";
import { approved, hire, setupCompany } from "./core-hr-fixture";

// 0-3 검증 시나리오용 회사(docs/phase0-3-plan.md).
// 회사 › 영업본부 › 영업1팀·영업2팀, 회사 › 마케팅팀, 회사 › 신사업TFT(한시), 회사 › 인사팀
export const TODAY = "2026-10-30";
export const PASSWORD = "test-pass-1234";

let seq = 0;

export async function setupAuthCompany(db: Db) {
  const company = await setupCompany(db);
  const { run, codes } = company;
  seq += 1;
  const domain = `c${seq}-${company.tenantId.slice(0, 8)}.test`;

  const data = await run(async (tx) => {
    const divisionHead = await createCode(tx, {
      kind: "duty",
      code: "DIVH",
      name: "본부장",
      isLeader: true,
    });
    const manager = await createCode(tx, { kind: "position", code: "P1", name: "매니저" });
    const { result: orgs } = await approved(tx, "2020-01-01", async (c) => {
      const sales = await addOrgCreate(tx, c, { name: "영업본부", unitId: codes.division });
      return {
        sales,
        team1: await addOrgCreate(tx, c, { name: "영업1팀", parentId: sales }),
        team2: await addOrgCreate(tx, c, { name: "영업2팀", parentId: sales }),
        marketing: await addOrgCreate(tx, c, { name: "마케팅팀" }),
        tft: await addOrgCreate(tx, c, { name: "신사업TFT", kind: "temporary" }),
        hrTeam: await addOrgCreate(tx, c, { name: "인사팀" }),
      };
    });
    const h = (name: string, orgId: string, extra: { dutyId?: string; gradeId?: string } = {}) =>
      hire(tx, "2024-01-01", { name, orgId, gradeId: codes.staff, positionId: manager, ...extra });
    const people = {
      divHead: await h("강본부", orgs.sales, { dutyId: divisionHead, gradeId: codes.manager }),
      lead1: await h("김일팀", orgs.team1, { dutyId: codes.teamLead }),
      a1: await h("나영업", orgs.team1),
      a2: await h("다영업", orgs.team1),
      lead2: await h("박이팀", orgs.team2, { dutyId: codes.teamLead }),
      b1: await h("라영업", orgs.team2),
      m1: await h("마마케", orgs.marketing),
      m2: await h("바마케", orgs.marketing),
      t1: await h("사신사", orgs.tft),
      hrAll: await h("아인사", orgs.hrTeam),
      hrSales: await h("자인사", orgs.hrTeam),
      exec: await h("차대표", orgs.hrTeam),
    };
    // 바마케는 겸직으로 신사업TFT 팀장
    await approved(tx, "2024-02-01", (c) =>
      addConcurrent(tx, c, people.m2, { orgId: orgs.tft, dutyId: codes.teamLead }),
    );

    const account = async (
      local: string,
      employeeId?: string,
      role?: Parameters<typeof assignRole>[2],
    ) => {
      const { userId } = await createUser(tx, {
        email: `${local}@${domain}`,
        employeeId,
        password: PASSWORD,
        mustChangePassword: false,
      });
      if (role) await assignRole(tx, userId, role);
      return userId;
    };
    const users = {
      admin: await account("admin", undefined, { role: "sysadmin" }),
      exec: await account("exec", people.exec, { role: "executive" }),
      hrAll: await account("hr", people.hrAll, { role: "hr", scope: "all" }),
      hrSales: await account("hr-sales", people.hrSales, {
        role: "hr",
        scope: "orgs",
        orgIds: [orgs.sales],
      }),
      divHead: await account("divhead", people.divHead),
      lead1: await account("lead1", people.lead1),
      a1: await account("a1", people.a1),
      m2: await account("m2", people.m2),
      // 영업2팀 리더이면서 마케팅팀 지정 범위 HR
      lead2: await account("lead2", people.lead2, {
        role: "hr",
        scope: "orgs",
        orgIds: [orgs.marketing],
      }),
    };
    return { orgs, people, users, codes: { ...codes, divisionHead, manager } };
  });

  // 로그인 사용자로 실행(오늘은 기본 TODAY)
  const as = <T>(
    user: keyof typeof data.users,
    fn: (tx: Tx) => Promise<T>,
    opts: ContextOptions = { today: TODAY },
  ) => withUser(db, { tenantId: company.tenantId, userId: data.users[user] }, fn, opts);

  const email = (local: string) => `${local}@${domain}`;
  return { ...company, ...data, as, email, domain };
}
