import type { Db } from "@/db/client";
import { assignRole, createUser } from "@/modules/auth";
import { addHires, addOrgCreate, confirmChange, createChange, type HireInput } from "./changes";
import { createCode } from "./codes";
import { createTenant, withTenant } from "./tenant";

// 개발·시연용 가상 회사(PRD 14.5). 실제 개인정보는 쓰지 않는다.
const SURNAMES = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임"];
const GIVEN = ["민준", "서연", "도윤", "지우", "하준", "서윤", "시우", "하은", "주원", "지민"];

export const SAMPLE_START = "2020-01-01";
// 시험 계정 비밀번호(개발·시연용, PRD 14.4-10 규칙을 만족)
export const SAMPLE_PASSWORD = "sample1234";

export async function createSampleCompany(
  db: Db,
  opts: { name?: string; employees?: number; emailDomain?: string } = {},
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
    const jobs = {
      hr: await code("job", "J_HR", "인사"),
      finance: await code("job", "J_FIN", "재무"),
      sales: await code("job", "J_SALES", "영업"),
      dev: await code("job", "J_DEV", "소프트웨어 개발"),
      design: await code("job", "J_DESIGN", "디자인"),
      management: await code("job", "J_MGMT", "경영관리"),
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
    // 팀 순서(인사·재무·영업1·영업2·플랫폼·서비스·디자인)에 맞춘 직무
    const teamJobs = [
      jobs.hr,
      jobs.finance,
      jobs.sales,
      jobs.sales,
      jobs.dev,
      jobs.dev,
      jobs.design,
    ];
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
          jobId: jobs.management,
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
        jobId: teamJobs[n % teams.length],
      });
    }
    const employeeIds = await addHires(tx, hireChange, people);
    await confirmChange(tx, hireChange);

    // 역할별 시험 계정(PRD 14.4-10). 사원 배치: 0~2 본부장, 3~9 팀장(인사·재무·영업1·영업2·
    // 플랫폼·서비스·디자인 순), 10부터 팀원(10 인사팀, 11 재무팀, 12 영업1팀 ...)
    const domain = opts.emailDomain ?? `${tenantId.slice(0, 8)}.example.com`;
    const accounts: { email: string; role: string; employeeId?: string }[] = [];
    const account = async (
      local: string,
      role: string,
      employeeId?: string,
      assign?: Parameters<typeof assignRole>[2],
    ) => {
      const email = `${local}@${domain}`;
      const { userId } = await createUser(tx, {
        email,
        employeeId,
        password: SAMPLE_PASSWORD,
        mustChangePassword: false,
      });
      if (assign) await assignRole(tx, userId, assign);
      accounts.push({ email, role, employeeId });
    };
    if (employeeIds.length >= 13) {
      await account("admin", "시스템 관리자", undefined, { role: "sysadmin" });
      await account("exec", "경영진(경영지원본부장)", employeeIds[0], { role: "executive" });
      await account("hr", "HR 담당자 전사(인사팀)", employeeIds[10], { role: "hr", scope: "all" });
      await account("hr-sales", "HR 담당자 영업본부 지정(재무팀)", employeeIds[11], {
        role: "hr",
        scope: "orgs",
        orgIds: [sales],
      });
      await account("leader", "리더(영업1팀장)", employeeIds[5]);
      await account("member", "구성원(영업1팀)", employeeIds[12]);
    }

    return {
      tenantId,
      rootOrgId,
      units,
      grades,
      duties,
      employmentTypes,
      jobs,
      orgs: { support, sales, dev, teams },
      employeeIds,
      accounts,
    };
  });
}

// 데이터 이관 시연용 빈 회사(PRD 14.4-12). 표준 이관을 할 시스템 관리자 계정만 있다.
export async function createEmptyCompany(db: Db, opts: { name?: string } = {}) {
  const { tenantId } = await createTenant(db, { name: opts.name ?? "이관시연회사" });
  return withTenant(db, tenantId, async (tx) => {
    const email = `admin@${tenantId.slice(0, 8)}.example.com`;
    const { userId } = await createUser(tx, {
      email,
      password: SAMPLE_PASSWORD,
      mustChangePassword: false,
    });
    await assignRole(tx, userId, { role: "sysadmin" });
    return { tenantId, accounts: [{ email, role: "시스템 관리자(데이터 이관용)" }] };
  });
}
