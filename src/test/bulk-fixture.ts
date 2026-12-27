import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import type { Db } from "@/db/client";
import { createUser } from "@/modules/auth";
import { addHire } from "@/modules/core-hr";
import { employees } from "@/modules/core-hr/schema";
import { ContractBulk } from "@/modules/econtract";
import { BUILTIN } from "@/modules/econtract/builtin";
import { defaults } from "@/modules/econtract/content";
import { PASSWORD } from "./auth-fixture";
import { approved } from "./core-hr-fixture";
import { EMPLOYMENT } from "./econtract-fixture";
import { setupSigning } from "./signing-fixture";

// 일괄 등록 시험. 계정이 있는 직원만 쓴다.
export const COMMON = {
  // 화면은 서식의 기본값을 미리 채운다.
  ...defaults(BUILTIN.employment).values,
  "회사 서명자 직함": "대표이사",
  "계약 시작일": "2026-11-01",
  "근무 장소": "합성 사업장",
  "담당 업무": "합성 업무",
  "회사 주소": "합성 회사 주소",
  "회사 대표자": "합성 대표",
};
export type Line = Record<string, ExcelJS.CellValue>;
export const line = (empNo: string, name: string, wage: number, over: Line = {}): Line => ({
  사번: empNo,
  "직원 이름": name,
  "월 임금": wage,
  "임금 구성과 계산 방법": `기본급 월 ${wage.toLocaleString("ko-KR")}원`,
  "직원 주소": `합성 ${name} 주소`,
  ...over,
});

// 내려받은 양식을 채워 다시 올리는 것과 같다.
export async function fillSheet(
  template: Uint8Array,
  lines: Line[],
  change?: (ws: ExcelJS.Worksheet) => void,
) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(template) as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("계약") as ExcelJS.Worksheet;
  const at = new Map<string, number>();
  ws.getRow(1).eachCell((cell, column) => {
    at.set(String(cell.value), column);
  });
  lines.forEach((values, i) => {
    for (const [name, value] of Object.entries(values)) {
      const column = at.get(name);
      if (!column) throw new Error(`없는 열: ${name}`);
      ws.getCell(i + 2, column).value = value;
    }
  });
  change?.(ws);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

export async function setupBulk(db: Db) {
  const c = await setupSigning(db);
  const bulk = new ContractBulk(() => c.contractKeys);
  const rows = await db.select().from(employees).where(eq(employees.tenantId, c.tenantId));
  const empNo = (id: string) => rows.find((r) => r.id === id)?.empNo ?? "";
  const { file: blank } = await c.as("hrAll", (tx) => bulk.sheet(tx, "employment"));
  const people: [string, string][] = [
    [empNo(c.people.a1), "나영업"],
    [empNo(c.people.m2), "바마케"],
    [empNo(c.people.lead1), "김일팀"],
  ];
  const lines = people.map(([no, name], i) => line(no, name, 3_000_000 + i * 100_000));
  const options = {
    template: EMPLOYMENT as unknown,
    companySignerId: c.users.exec as unknown,
    companySignerName: null as unknown,
    common: COMMON as unknown,
    days: 7 as unknown,
  };
  const check = (file: Uint8Array, over: Partial<typeof options> = {}) =>
    c.as("hrAll", (tx) => bulk.check(tx, file, { ...options, ...over }));
  // 검사하고 그대로 요청한 묶음
  const requested = async (over: Line[] = lines) => {
    const file = await fillSheet(blank, over);
    const checked = await check(file);
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    const { id } = await c.as("hrAll", (tx) =>
      bulk.request(tx, file, options, {
        digest: checked.digest,
        amounts: true,
        duplicates: true,
      }),
    );
    return id;
  };
  return {
    ...c,
    bulk,
    blank,
    people,
    people2: c.people,
    lines,
    options,
    check,
    requestedBatch: requested,
    empNo,
  };
}

// 계정이 있는 합성 직원을 한 번에 더한다.
export const addStaff = (c: Awaited<ReturnType<typeof setupBulk>>, count: number) =>
  c.run(async (tx) => {
    const { result } = await approved(tx, "2024-03-01", async (change) => {
      const hired: { id: string; empNo: string; name: string }[] = [];
      for (let i = 1; i <= count; i++) {
        const [empNo, name] = [`B${String(i).padStart(4, "0")}`, `합성직원${i}`];
        const id = await addHire(tx, change, {
          empNo,
          name,
          orgId: c.orgs.team1,
          gradeId: c.codes.staff,
          positionId: c.codes.manager,
        });
        hired.push({ id, empNo, name });
      }
      return hired;
    });
    for (const { id, empNo } of result)
      await createUser(tx, {
        email: `${empNo.toLowerCase()}@${c.domain}`,
        employeeId: id,
        password: PASSWORD,
        mustChangePassword: false,
      });
    return result;
  });
