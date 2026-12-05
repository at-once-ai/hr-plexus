import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { LIMITS, tooLong, tooLongMessage } from "@/lib/input";
import {
  assignRole,
  type ContextOptions,
  createInvitedUser,
  currentActor,
  issueEmailToken,
  listUsers,
  recordAudit,
  todayOf,
  withContext,
} from "@/modules/auth";
import { headcountAsOf, setupTenant } from "@/modules/core-hr";
import {
  creditMonthlyTotals,
  isModuleCode,
  listPeriods,
  type ModuleCode,
  moduleLabel,
  startSubscription,
} from "@/modules/subscription";
import { OperatorError } from "./errors";

// 운영사 고객사 개통·목록(PRD 4.3, 14.4-15).
// 운영사 명령(`npm run tenant`)에서만 부른다. 인터넷에 열린 API는 만들지 않는다.
// 운영사는 고객사의 인사 데이터를 보지 않는다. 목록은 숫자·설정만 돌려준다.

export const DEFAULT_TIMEZONE = "Asia/Seoul";
const TIMEZONE_MAX = 64;
// 줄바꿈 등 제어 문자는 이름에 받지 않는다
const CONTROL = /\p{Cc}/u;

export type OpenTenantInput = {
  name: string;
  adminEmail: string;
  timezone?: string;
  // 구독(선택). 모듈을 적으면 시작일·근거도 적는다(PRD 14.4-14)
  modules?: string[];
  startDate?: string;
  basis?: string;
  // 같은 이름 고객사가 이미 있어도 만든다
  confirmDuplicateName?: boolean;
};

export type OpenTenantResult = {
  tenantId: string;
  rootOrgId: string;
  adminUserId: string;
  adminEmail: string;
  // 명령 화면에 출력하지 않고 메일 발송에만 사용
  inviteToken: string;
  modules: ModuleCode[];
};

function checkName(value: string) {
  const name = value.trim();
  if (!name) throw new OperatorError("INVALID_NAME", "회사 이름을 입력하세요.");
  if (tooLong(name, LIMITS.name)) {
    throw new OperatorError("INVALID_NAME", tooLongMessage("회사 이름", LIMITS.name));
  }
  if (CONTROL.test(name)) {
    throw new OperatorError(
      "INVALID_NAME",
      "회사 이름에 줄바꿈 같은 제어 문자를 넣을 수 없습니다.",
    );
  }
  return name;
}

function checkModules(input: OpenTenantInput): ModuleCode[] {
  const modules = [...new Set((input.modules ?? []).map((m) => m.trim()).filter(Boolean))];
  for (const m of modules) {
    if (!isModuleCode(m)) throw new OperatorError("INVALID_MODULE", `없는 모듈입니다: ${m}`);
  }
  if (modules.length === 0 && (input.startDate || input.basis)) {
    throw new OperatorError("MODULES_REQUIRED", "시작일·근거를 적었으면 구독할 모듈도 적으세요.");
  }
  if (modules.length > 0 && !input.startDate) {
    throw new OperatorError("START_REQUIRED", "구독할 모듈을 적었으면 시작일도 적으세요.");
  }
  return modules as ModuleCode[];
}

async function checkTimezone(tx: Tx, value: string | undefined) {
  const timezone = value?.trim() || DEFAULT_TIMEZONE;
  if (!tooLong(timezone, TIMEZONE_MAX)) {
    const found = await tx.execute(
      sql`select 1 from pg_timezone_names where name = ${timezone} limit 1`,
    );
    if (found.rows.length > 0) return timezone;
  }
  throw new OperatorError(
    "INVALID_TIMEZONE",
    `없는 시간대입니다: ${timezone} (예: Asia/Seoul, America/New_York)`,
  );
}

// 같은 이름(대소문자·앞뒤 공백 무시)의 고객사 ID. 고객사 표 전체를 보므로 문맥 밖(운영사 DB 연결)에서 읽는다.
export async function tenantsNamed(db: Db, name: string) {
  const result = await db.execute(
    sql`select id from tenants where lower(btrim(name)) = lower(${name.trim()}) order by created_at`,
  );
  return (result.rows as { id: string }[]).map((r) => r.id);
}

// 운영사: 고객사 개통. 고객사·최상위 조직 "회사", 첫 시스템 관리자(사원 연결 없음, 임시 비밀번호),
// 적었으면 구독 기간을 한 트랜잭션에서 만든다. 하나라도 실패하면 아무것도 만들지 않는다.
export async function openTenant(
  db: Db,
  input: OpenTenantInput,
  opts: ContextOptions = {},
): Promise<OpenTenantResult> {
  const name = checkName(input.name);
  const modules = checkModules(input);
  if (!input.confirmDuplicateName) {
    const same = await tenantsNamed(db, name);
    if (same.length > 0) {
      throw new OperatorError(
        "DUPLICATE_NAME",
        `같은 이름의 고객사가 이미 있습니다(${same.join(", ")}). 다른 회사가 맞으면 --확인을 붙여 다시 실행하세요.`,
      );
    }
  }
  const tenantId = crypto.randomUUID();
  return withContext(
    db,
    tenantId,
    { kind: "system" },
    async (tx) => {
      const timezone = await checkTimezone(tx, input.timezone);
      const rootOrgId = await setupTenant(tx, { name, timezone });
      const invite = await createInvitedUser(tx, { email: input.adminEmail });
      const { userId } = invite;
      await assignRole(tx, userId, { role: "sysadmin" });
      for (const module of modules) {
        await startSubscription(tx, {
          module,
          startDate: input.startDate ?? "",
          basis: input.basis ?? "",
        });
      }
      // 비밀번호는 남기지 않는다
      await recordAudit(tx, {
        action: "tenant.open",
        targetType: "tenant",
        targetId: tenantId,
        detail: { operator: true, name, timezone, adminUserId: userId, modules },
      });
      return {
        tenantId,
        rootOrgId,
        adminUserId: userId,
        adminEmail: invite.email,
        inviteToken: invite.token,
        modules,
      };
    },
    opts,
  );
}

export async function prepareFirstAdminInvite(db: Db, tenantId: string, now = new Date()) {
  return withContext(
    db,
    tenantId,
    { kind: "system" },
    async (tx) => {
      const result = await tx.execute(sql`
      select u.id as user_id, u.must_change_password
      from audit_logs a
      join users u on u.id = (a.detail->>'adminUserId')::uuid and u.tenant_id = a.tenant_id
      where a.tenant_id = ${tenantId} and a.action = 'tenant.open' and a.target_id = ${tenantId}
        and u.disabled_at is null
      order by a.at desc limit 1
    `);
      const row = result.rows[0] as { user_id: string; must_change_password: boolean } | undefined;
      if (!row)
        throw new OperatorError("FIRST_ADMIN_NOT_FOUND", "첫 관리자 계정을 찾을 수 없습니다.");
      if (!row.must_change_password)
        throw new OperatorError("FIRST_ADMIN_ACTIVE", "초대가 완료된 첫 관리자 계정입니다.");
      const issued = await issueEmailToken(tx, row.user_id, "invite", now);
      await recordAudit(tx, {
        action: "account.invite.send",
        targetType: "user",
        targetId: row.user_id,
      });
      return issued;
    },
    { now },
  );
}

export type TenantStatus = "사용 중" | "개통 예정" | "구독 없음" | "도입 준비";

// 상태는 저장하지 않고 오늘(고객사 시간대) 기준 구독 기간으로 계산한다(PRD 14.4-15).
export function statusOf(
  periods: { startDate: string; endDate: string | null }[],
  today: string,
): TenantStatus {
  if (periods.some((p) => p.startDate <= today && (p.endDate === null || p.endDate >= today))) {
    return "사용 중";
  }
  if (periods.some((p) => p.startDate > today)) return "개통 예정";
  return periods.length > 0 ? "구독 없음" : "도입 준비";
}

export type TenantSummary = {
  tenantId: string;
  name: string;
  openedOn: string;
  timezone: string;
  today: string;
  status: TenantStatus;
  // 오늘 구독 중인 모듈 이름
  modules: string[];
  headcount: number;
  accounts: number;
  // 이번 달(고객사 시간대) AI 크레딧 합계(바로잡기 반영)
  creditsThisMonth: number;
};

// 한 고객사의 숫자·설정. 시스템 문맥에서 운영사 명령만 부른다.
async function summarize(tx: Tx) {
  const actor = await currentActor(tx);
  if (actor?.kind !== "system") throw new OperatorError("FORBIDDEN", "운영사만 할 수 있습니다.");
  const today = await todayOf(tx);
  const periods = await listPeriods(tx);
  const month = today.slice(0, 7);
  const credits = (await creditMonthlyTotals(tx))
    .filter((t) => t.month === month)
    .reduce((sum, t) => sum + t.total, 0);
  const active = periods.filter(
    (p) => p.startDate <= today && (p.endDate === null || p.endDate >= today),
  );
  return {
    today,
    status: statusOf(periods, today),
    modules: [...new Set(active.map((p) => moduleLabel(p.module)))],
    headcount: await headcountAsOf(tx, today),
    accounts: (await listUsers(tx)).length,
    creditsThisMonth: credits,
  };
}

// 운영사: 고객사 목록(숫자·설정만). 사원 이름·조직 이름·이메일은 돌려주지 않는다(PRD 4.3).
export async function listTenants(db: Db, opts: ContextOptions = {}): Promise<TenantSummary[]> {
  // 고객사 표 전체는 문맥 밖(운영사 DB 연결)에서 설정 칸만 읽는다
  const result = await db.execute(sql`
    select id, name, timezone, ((created_at at time zone timezone)::date)::text as opened_on
    from tenants order by created_at, id
  `);
  const rows = result.rows as { id: string; name: string; timezone: string; opened_on: string }[];
  const list: TenantSummary[] = [];
  for (const row of rows) {
    const numbers = await withContext(db, row.id, { kind: "system" }, summarize, opts);
    list.push({
      tenantId: row.id,
      name: row.name,
      openedOn: row.opened_on,
      timezone: row.timezone,
      ...numbers,
    });
  }
  return list;
}
