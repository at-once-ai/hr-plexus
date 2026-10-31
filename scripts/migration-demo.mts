// 데이터 이관 대량 시연용 파일과 계정(가상 데이터, PRD 14.4-12). 개발 PC 전용.
// 1) npm run migration:demo -- standard [인원]      → .data/이관샘플_대량.xlsx (기본 1,000명, 조직 28개, 코드·사번은 비워 자동 부여)
// 2) 화면에서 표준 이관을 반영한 뒤
//    npm run migration:demo -- history <고객사 ID> [퇴사자 수]
//    → 전사 HR 계정(hr@…, 경영지원본부 기획팀장 사원 연결)과 경영진 계정을 만들고
//      .data/과거이력샘플_대량.xlsx, .data/과거이력샘플_대량_오류.xlsx 를 만든다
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
import { type DemoBase, demoEmpNos, demoHistoryData, demoStandardData } from "@/test/demo-data";
import { makeHistoryFile } from "@/test/history-fixture";
import { makeFile } from "@/test/migration-fixture";

if (isProduction()) {
  console.error("운영 모드에서는 시연 파일을 만들지 않습니다.");
  process.exit(1);
}
mkdirSync("./.data", { recursive: true });
const [mode, arg1, arg2] = process.argv.slice(2);

if (mode === "standard") {
  const n = Number(arg1 ?? 1000);
  writeFileSync("./.data/이관샘플_대량.xlsx", await makeFile(demoStandardData(n)));
  console.log(`만들었습니다: .data/이관샘플_대량.xlsx (사원 ${n}명, 조직 28개)`);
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
  const byNo = new Map(people.map((p) => [p.empNo, p]));
  const accounts: { email: string; role: string }[] = [];
  const account = async (
    local: string,
    role: string,
    empNo: string,
    assign: Parameters<typeof assignRole>[2],
  ) => {
    const email = `${local}@${prefix}.example.com`;
    try {
      const { userId } = await createUser(tx, {
        email,
        employeeId: byNo.get(empNo)?.employeeId,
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
  await account("hr", "HR 담당자 전사(경영지원본부 기획팀장)", demoEmpNos(1000)[6], {
    role: "hr",
    scope: "all",
  });
  await account("exec", "경영진(경영지원본부장)", demoEmpNos(1000)[0], { role: "executive" });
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
writeFileSync("./.data/과거이력샘플_대량.xlsx", await makeHistoryFile(template, data));

// 오류 파일: 옛 이름으로 조직을 고름, 폐지 뒤 퇴사, 날짜 형식, 없는 직급
const broken = demoHistoryData(base, retireeCount);
const hireRow = broken.appointments.findIndex(
  (r) => r[2] === "입사" && r[3] === "영업본부 > 국내영업팀",
);
if (hireRow >= 0) broken.appointments[hireRow][3] = "영업본부 > 영업1팀";
const retire = broken.appointments.findIndex((r) => r[0] === "X0002" && r[2] === "퇴사");
broken.appointments[retire][1] = "2020-06-01";
broken.retirees[2][2] = "작년 3월";
broken.appointments[0][4] = "이사";
writeFileSync("./.data/과거이력샘플_대량_오류.xlsx", await makeHistoryFile(template, broken));

console.log(
  `만들었습니다: .data/과거이력샘플_대량.xlsx (발령 이력 ${data.appointments.length.toLocaleString()}행, 퇴사자 ${retireeCount}명, 과거 조직 ${data.pastOrgs.length}개), .data/과거이력샘플_대량_오류.xlsx`,
);
console.log(`시험 계정 (비밀번호 ${SAMPLE_PASSWORD}):`);
for (const a of setup.accounts) console.log(`  ${a.email}  ${a.role}`);
