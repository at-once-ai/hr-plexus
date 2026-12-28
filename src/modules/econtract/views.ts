import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { requireSubscribed } from "@/modules/subscription";
import type { ContractStatus, ContractSummary, EmployeeOption, SignerOption } from "./client";
import type { Area } from "./content";
import { ContractError } from "./terms";

const SIZE = 20;
const search = (value: string, max = 100) => {
  const text = value.trim();
  if (text.length > max) throw new ContractError("INPUT", `검색어는 ${max}자 이내로 입력하세요.`);
  return text;
};
const pageOf = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000)
    throw new ContractError("INPUT", "쪽 번호를 확인하세요.");
  return value;
};
async function documents(
  tx: Tx,
  area: Area | "",
  id: string | null,
  status: string,
  query: string,
  page: number,
) {
  const result = await tx.execute(
    sql`select id, employee_name as "employeeName", emp_no as "empNo", signer_name as "signerName",
      signer_emp_no as "signerEmpNo", template, status, revision, created_on as "createdOn",
      requested_on as "requestedOn", due_on as "dueOn", overdue, parties_ok as "partiesOk",
      consent_choice as "consentChoice"
      from app_econtract_documents(${area}, ${id}::uuid, ${status}, ${query}, ${SIZE + 1}, ${(page - 1) * SIZE})`,
  );
  return result.rows as ContractSummary[];
}
// 회사 시간대의 지금. 열람자 표시와 내려받은 사본에 쓴다.
export async function companyTime(tx: Tx) {
  const result = await tx.execute(
    sql`select to_char(now() at time zone timezone, 'YYYY-MM-DD HH24:MI:SS') as at from tenants where id = app_tenant_id()`,
  );
  return (result.rows[0] as { at: string }).at;
}
// 범위 확인은 DB 함수가 한다. 그 구역의 권한이 없으면 빈 목록이다.
export const contractViews = {
  // 외부인 링크의 상태. 링크를 쓸 수 있는 때가 아니거나 권한이 없으면 null
  async link(tx: Tx, id: string) {
    const result = await tx.execute(
      sql`select locked, issued_at as "issuedAt" from app_econtract_link_state(${id}::uuid)`,
    );
    const row = result.rows[0] as { locked: boolean; issuedAt: string | Date } | undefined;
    return row ? { locked: row.locked, issuedAt: new Date(row.issuedAt) } : null;
  },
  async list(
    tx: Tx,
    input: { area?: Area; status?: ContractStatus; query?: string; page?: number },
  ) {
    await requireSubscribed(tx, "econtract");
    const page = pageOf(input.page ?? 1);
    const area = input.area ?? "hr";
    const rows = await documents(
      tx,
      area,
      null,
      input.status ?? "",
      search(input.query ?? ""),
      page,
    );
    return { rows: rows.slice(0, SIZE), page, more: rows.length > SIZE };
  },
  async summary(tx: Tx, id: string): Promise<ContractSummary | null> {
    return (await documents(tx, "", id, "", "", 1))[0] ?? null;
  },
  async employees(tx: Tx, query: string) {
    await requireSubscribed(tx, "econtract");
    const result = await tx.execute(
      sql`select id, name, emp_no as "empNo", user_id as "userId"
        from app_econtract_employees(${search(query)}, ${SIZE + 1})`,
    );
    const rows = result.rows as EmployeeOption[];
    return { rows: rows.slice(0, SIZE), more: rows.length > SIZE };
  },
  async signers(tx: Tx, query: string) {
    await requireSubscribed(tx, "econtract");
    // 사원과 연결되지 않은 계정은 로그인 이메일 전체로 찾는다.
    const text = search(query, 254);
    if (text.length < 2)
      throw new ContractError("INPUT", "이름이나 사번을 두 글자 이상 입력하세요.");
    const result = await tx.execute(
      sql`select user_id as "userId", name, emp_no as "empNo" from app_econtract_signers(${text})`,
    );
    const rows = result.rows as SignerOption[];
    return { rows: rows.slice(0, SIZE), more: rows.length > SIZE };
  },
};
