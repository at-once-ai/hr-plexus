import type { Db } from "@/db/client";
import { addHires, addOrgCreate, confirmChange, createChange, type HireInput } from "./changes";
import { createCode } from "./codes";
import { createTenant, withTenant } from "./tenant";

// 개발·시연용 가상 회사(PRD 14.5). 실제 개인정보는 쓰지 않는다.
const SURNAMES = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임"];
const GIVEN = ["민준", "서연", "도윤", "지우", "하준", "서윤", "시우", "하은", "주원", "지민"];

export const SAMPLE_START = "2020-01-01";

export async function createSampleCompany(
  db: Db,
  opts: { name?: string; employees?: number } = {},
) {
  const total = opts.employees ?? 50;
  const { tenantId, rootOrgId } = await createTenant(db, { name: opts.name ?? "가상회사" });

  return withTenant(db, tenantId, async (tx) => {
    const code = (
      kind: Parameters<typeof createCode>[1]["kind"],
      c: string,
      name: string,
      isLeader = false,
    ) => createCode(tx, { kind, code: c, name, isLeader });
    const units = {
      division: await code("org_unit", "DIV", "본부"),
      office: await code("org_unit", "OFC", "실"),
      team: await code("org_unit", "TEAM", "팀"),
    };
    const grades = [
      await code("grade", "G1", "사원"),
      await code("grade", "G2", "대리"),
      await code("grade", "G3", "과장"),
      await code("grade", "G4", "차장"),
      await code("grade", "G5", "부장"),
    ];
    const duties = {
      divisionHead: await code("duty", "D_DIV", "본부장", true),
      officeHead: await code("duty", "D_OFC", "실장", true),
      teamLead: await code("duty", "D_TEAM", "팀장", true),
    };
    const employmentTypes = {
      regular: await code("employment_type", "REG", "정규직"),
      contract: await code("employment_type", "CON", "계약직"),
    };

    const orgChange = await createChange(tx, {
      kind: "org",
      effectiveDate: SAMPLE_START,
      title: "샘플 조직 구성",
    });
    const division = (name: string) =>
      addOrgCreate(tx, orgChange, { name, unitId: units.division });
    const team = (name: string, parentId?: string) =>
      addOrgCreate(tx, orgChange, { name, parentId, unitId: units.team });
    const support = await division("경영지원본부");
    const sales = await division("영업본부");
    const dev = await division("개발본부");
    const teams = [
      await team("인사팀", support),
      await team("재무팀", support),
      await team("영업1팀", sales),
      await team("영업2팀", sales),
      await team("플랫폼팀", dev),
      await team("서비스팀", dev),
      // 상위 조직 없이 만든 팀은 회사 직속이 된다
      await team("디자인팀"),
    ];
    await confirmChange(tx, orgChange);

    // 본부장 3명, 각 팀 첫 번째 사람은 팀장, 나머지는 팀에 고르게 배치
    const hireChange = await createChange(tx, {
      kind: "hire",
      effectiveDate: SAMPLE_START,
      title: "샘플 사원 등록",
    });
    const people: HireInput[] = [];
    const divisions = [support, sales, dev];
    for (let i = 0; i < total; i += 1) {
      const name = `${SURNAMES[i % 10]}${GIVEN[Math.floor(i / 10) % 10]}`;
      const empNo = `S${String(i + 1).padStart(4, "0")}`;
      const base = {
        empNo,
        name,
        employmentTypeId: i % 10 === 9 ? employmentTypes.contract : employmentTypes.regular,
      };
      if (i < divisions.length) {
        people.push({
          ...base,
          orgId: divisions[i],
          gradeId: grades[4],
          dutyId: duties.divisionHead,
        });
        continue;
      }
      const n = i - divisions.length;
      const isLead = n < teams.length;
      people.push({
        ...base,
        orgId: teams[n % teams.length],
        gradeId: isLead ? grades[3] : grades[n % 3],
        dutyId: isLead ? duties.teamLead : undefined,
      });
    }
    const employeeIds = await addHires(tx, hireChange, people);
    await confirmChange(tx, hireChange);

    return {
      tenantId,
      rootOrgId,
      units,
      grades,
      duties,
      employmentTypes,
      orgs: { support, sales, dev, teams },
      employeeIds,
    };
  });
}
