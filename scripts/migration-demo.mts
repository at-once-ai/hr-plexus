// 데이터 이관 시연용 파일과 계정(가상 데이터, PRD 14.4-12). 개발 PC 전용.
// 파일은 모두 .data/시연파일/ 에 번호를 붙여 만들고, 용도는 같은 폴더의 읽어보기.txt에 적는다.
// 1) npm run migration:demo -- standard [인원]   (npm run migration:sample 은 50명)
//    → 01 표준 이관 빈 양식, 02 채운 예시, 03 오류 예시, 04 사번 밀림 예시
// 2) 화면에서 02를 표준 이관으로 반영한 뒤
//    npm run migration:demo -- history <고객사 ID> [퇴사자 수]
//    → 전사 HR 계정(hr@…, 경영지원본부 기획팀장 사원 연결)과 경영진 계정을 만들고
//      05 과거 이력 빈 양식(이 회사용), 06 채운 예시, 07 오류 예시
// 3) npm run migration:demo -- check <고객사 ID> <날짜...>
//    → 그 날짜의 조직도(조직별 주 소속 인원)와 재직·휴직·퇴사 인원을 출력한다(0단계에는 조직도 화면이 없음)
import { mkdirSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { isProduction, loadEnv } from "@/config/env";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { assignRole, createUser, withUser } from "@/modules/auth";
import { users as userTable } from "@/modules/auth/schema";
import {
  employeesAsOf,
  flattenOrgChart,
  listCodes,
  migrationInfo,
  orgChartAsOf,
  SAMPLE_PASSWORD,
  withTenant,
} from "@/modules/core-hr";
import { historyTemplate } from "@/modules/migration";
import { HISTORY_SHEET } from "@/modules/migration/sheets";
import { buildTemplate } from "@/modules/migration/template";
import { type DemoBase, demoHistoryData, demoName, demoStandardData } from "@/test/demo-data";
import { makeHistoryFile } from "@/test/history-fixture";
import { makeFile } from "@/test/migration-fixture";

if (isProduction()) {
  console.error("운영 모드에서는 시연 파일을 만들지 않습니다.");
  process.exit(1);
}
const DIR = "./.data/시연파일";
mkdirSync(DIR, { recursive: true });
const [mode, arg1, arg2] = process.argv.slice(2);

const README = `데이터 이관 시연 파일 (npm run migration:demo 로 만듦, 가상 데이터)

실제로 고객이 쓰는 파일은 화면에서 내려받는 "템플릿" 두 가지뿐입니다.
- 표준 이관: "데이터 이관" 화면의 템플릿 내려받기 → 01과 같은 파일
- 과거 이력: "과거 이력 이관" 화면의 템플릿 내려받기 → 05와 같은 파일(회사마다 현재 조직·코드가 채워져 다름)
02~04, 06~07은 시연·시험용으로 템플릿에 가상 데이터를 채운 예시입니다.

표준 이관 (시스템 관리자, "데이터 이관" 화면)
01_표준이관_빈양식.xlsx         화면에서 내려받는 템플릿과 같음
02_표준이관_예시.xlsx           채운 예시. 코드·사번은 비워 자동 부여(사번 칸 수식이 입사일 순 사번을 보여줌), 겸직은 "사번 이름"
03_표준이관_오류예시.xlsx       02에 오류 3건(없는 직급, 날짜 형식, 재직 상태 값)
04_표준이관_사번밀림예시.xlsx   02의 겸직을 적은 뒤 2007년 1월 입사자를 더해 자동 사번이 밀린 경우 → "사번 불일치" 오류

과거 이력 (전사 HR, "과거 이력 이관" 화면, 02를 반영한 회사에서)
05_과거이력_빈양식.xlsx         그 회사 화면에서 내려받는 템플릿과 같음
06_과거이력_예시.xlsx           채운 예시. 퇴사자 사번은 비워 자동(그 해 기존 사번 다음), 발령 이력에서 퇴사자는 "사번 이름"
07_과거이력_오류예시.xlsx       06에 오류 4건(옛 조직 이름, 폐지 뒤 퇴사, 퇴사자 이름 없음, 없는 직급)

순서: npm run db:seed -- empty → migration:demo -- standard → 화면에서 02 반영 → migration:demo -- history <고객사 ID> → 화면에서 06 반영
`;

if (mode === "standard") {
  const n = Number(arg1 ?? 1000);
  const data = demoStandardData(n);
  writeFileSync(`${DIR}/01_표준이관_빈양식.xlsx`, await buildTemplate());
  writeFileSync(`${DIR}/02_표준이관_예시.xlsx`, await makeFile(data));
  // 오류 3건: 없는 직급, 날짜 형식, 재직 상태 값
  const broken = demoStandardData(n);
  broken.employees[0][4] = "이사";
  broken.employees[Math.min(n - 1, 500)][2] = "작년 3월";
  broken.employees[Math.min(n - 1, 300)][9] = "퇴직";
  writeFileSync(`${DIR}/03_표준이관_오류예시.xlsx`, await makeFile(broken));
  // 사번 밀림: 겸직 시트를 적은 뒤 2007년 1월 10일 입사자를 더함 → 2007년 입사자 사번이 하나씩 밀림
  const shifted = demoStandardData(n);
  const extra = [...shifted.employees[1]];
  extra[1] = "추가입사";
  extra[2] = "2007-01-10";
  extra[6] = null;
  shifted.employees.push(extra);
  writeFileSync(`${DIR}/04_표준이관_사번밀림예시.xlsx`, await makeFile(shifted));
  writeFileSync(`${DIR}/읽어보기.txt`, README);
  console.log(`만들었습니다: ${DIR}/01~04 (사원 ${n}명, 조직 28개), 읽어보기.txt`);
  process.exit(0);
}

if (mode === "check" && arg1) {
  const { client, db } = createDb(loadEnv().pgliteDataDir);
  await runMigrations(client);
  for (const date of process.argv.slice(4)) {
    await withTenant(db, arg1, async (tx) => {
      const root = await orgChartAsOf(tx, date);
      const people = await employeesAsOf(tx, date);
      const leave = people.filter((p) => p.status === "leave").length;
      console.log(`\n[${date}] 재직 ${people.length}명(그중 휴직 ${leave}명)`);
      const print = (node: typeof root, depth: number) => {
        const concurrent = node.concurrentMembers.length
          ? `, 겸직 ${node.concurrentMembers.length}`
          : "";
        console.log(`${"  ".repeat(depth)}${node.name} (${node.headcount}명${concurrent})`);
        for (const child of node.children) print(child, depth + 1);
      };
      print(root, 0);
    });
  }
  await client.close();
  process.exit(0);
}

if (mode !== "history" || !arg1) {
  console.error(
    "사용: npm run migration:demo -- standard [인원] | history <고객사 ID> [퇴사자 수] | check <고객사 ID> <날짜...>",
  );
  process.exit(1);
}

const tenantId = arg1;
const retireeCount = Number(arg2 ?? 200);
const { client, db } = createDb(loadEnv().pgliteDataDir);
await runMigrations(client);
const prefix = tenantId.slice(0, 8);

// 기준일 상태와 계정
const setup = await withTenant(db, tenantId, async (tx) => {
  const migration = await migrationInfo(tx);
  if (!migration) throw new Error("표준 이관을 먼저 반영하세요.");
  const baseDate = migration.baseDate;
  const people = await employeesAsOf(tx, baseDate);
  const byName = new Map(people.map((p) => [p.name, p]));
  const accounts: { email: string; role: string }[] = [];
  const account = async (
    local: string,
    role: string,
    name: string,
    assign: Parameters<typeof assignRole>[2],
  ) => {
    const email = `${local}@${prefix}.example.com`;
    try {
      const { userId } = await createUser(tx, {
        email,
        employeeId: byName.get(name)?.employeeId,
        password: SAMPLE_PASSWORD,
        mustChangePassword: false,
      });
      await assignRole(tx, userId, assign);
      accounts.push({ email, role });
      return userId;
    } catch {
      accounts.push({ email, role: `${role} (이미 있음)` });
      return null;
    }
  };
  await account("hr", "HR 담당자 전사(경영지원본부 기획팀장)", demoName(6), {
    role: "hr",
    scope: "all",
  });
  await account("exec", "경영진(경영지원본부장)", demoName(0), { role: "executive" });
  return { baseDate, accounts };
});

const users = await withTenant(db, tenantId, (tx) => tx.select().from(userTable));
const hrId = users.find((u) => u.email === `hr@${prefix}.example.com`)?.id as string;

// 고객사 템플릿(현재 조직 고르는 이름)과 기준일 상태를 이름으로 바꾼다
const template = new Uint8Array(
  await withUser(db, { tenantId, userId: hrId }, (tx) => historyTemplate(tx)),
);
const wb = new ExcelJS.Workbook();
await wb.xlsx.load(Buffer.from(template) as unknown as ArrayBuffer);
const current = wb.getWorksheet(HISTORY_SHEET.currentOrgs) as ExcelJS.Worksheet;
const labelOfId = new Map<string, string>();
for (let r = 2; r <= current.rowCount; r++) {
  // 현재 조직 시트: 조직 코드, 조직(고르는 이름 = 전체 경로), 시스템 ID
  const label = String(current.getCell(r, 2).value ?? "");
  if (label) labelOfId.set(String(current.getCell(r, 3).value), label);
}

const base: DemoBase = await withTenant(db, tenantId, async (tx) => {
  const codes = new Map((await listCodes(tx)).map((c) => [c.id, c.name]));
  const name = (id: string | null) => (id ? (codes.get(id) ?? null) : null);
  const orgs = flattenOrgChart(await orgChartAsOf(tx, setup.baseDate)).filter((o) => !o.isRoot);
  const people = await employeesAsOf(tx, setup.baseDate);
  return {
    baseDate: setup.baseDate,
    orgs: orgs.map((o) => ({
      label: labelOfId.get(o.id) as string,
      name: o.name,
      parent: labelOfId.get(o.parentId ?? "") ?? null,
      unit: o.unit?.name ?? null,
    })),
    employees: people.map((p) => ({
      empNo: p.empNo,
      hireDate: p.hireDate,
      status: p.status,
      org: labelOfId.get(p.primaryOrgId ?? "") as string,
      grade: name(p.gradeId),
      position: name(p.positionId),
      duty: name(p.dutyId),
      job: name(p.jobId),
      type: name(p.employmentTypeId),
      concurrents: p.concurrents.map((c) => ({
        org: labelOfId.get(c.orgId) as string,
        duty: name(c.dutyId),
      })),
    })),
  };
});
await client.close();

const data = demoHistoryData(base, retireeCount);
writeFileSync(`${DIR}/05_과거이력_빈양식.xlsx`, template);
writeFileSync(`${DIR}/06_과거이력_예시.xlsx`, await makeHistoryFile(template, data));

// 오류 파일: 옛 이름으로 조직을 고름, 폐지 뒤 퇴사, 퇴사자 이름 없음, 없는 직급
const broken = demoHistoryData(base, retireeCount);
const hireRow = broken.appointments.findIndex(
  (r) => r[2] === "입사" && r[3] === "영업본부 > 국내영업팀",
);
if (hireRow >= 0) broken.appointments[hireRow][3] = "영업본부 > 영업1팀";
const retire = broken.appointments.findIndex(
  (r) => r[0] === broken.retireeRefs[1] && r[2] === "퇴사",
);
broken.appointments[retire][1] = "2020-06-01";
broken.retirees[2][1] = null;
// 이름을 비운 퇴사자는 "사번 이름" 확인을 할 수 없으므로 발령 이력에서는 사번만 쓴다
for (const r of broken.appointments) {
  if (r[0] === broken.retireeRefs[2]) r[0] = String(r[0]).split(" ")[0];
}
broken.appointments[0][4] = "이사";
writeFileSync(`${DIR}/07_과거이력_오류예시.xlsx`, await makeHistoryFile(template, broken));

console.log(
  `만들었습니다: ${DIR}/05~07 (발령 이력 ${data.appointments.length.toLocaleString()}행, 퇴사자 ${retireeCount}명, 과거 조직 ${data.pastOrgs.length}개)`,
);
console.log(`시험 계정 (비밀번호 ${SAMPLE_PASSWORD}):`);
for (const a of setup.accounts) console.log(`  ${a.email}  ${a.role}`);
