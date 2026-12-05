import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { LIMITS, tooLong, tooLongMessage } from "@/lib/input";
import {
  AccessDeniedError,
  currentActor,
  recordAudit,
  requirePermission,
  todayOf,
} from "@/modules/auth";
import { emitDue, recordEvents, voidScheduled } from "@/modules/events";
import { NOT_SUBSCRIBED, SubscriptionError } from "./errors";
import { ALWAYS_INCLUDED, isModuleCode, MODULES, type ModuleCode, moduleLabel } from "./modules";
import { moduleSubscriptions } from "./schema";

// 구독 기간(PRD 14.4-14).
// - 운영사가 계약을 확인하고 운영사 명령(시스템 문맥)으로 켠다. 고객사 시스템 관리자는 보기만 한다.
// - 지나간 날짜의 켜짐·꺼짐은 바꾸지 않는다. 시작일·종료일 변경은 오늘 이후로만.
// - 기간이 시작되면 그 모듈에만 "구독 시작" 이벤트를 낸다(예약은 시작일 0시 매일 처리).

export type Period = typeof moduleSubscriptions.$inferSelect;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function checkDate(value: string, label: string) {
  if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new SubscriptionError(`${label}은(는) 2026-11-01 같은 날짜로 입력하세요.`);
  }
  if (new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw new SubscriptionError(`${label}이(가) 없는 날짜입니다.`);
  }
}

function checkText(value: string | undefined, label: string) {
  const text = value?.trim() ?? "";
  if (!text) throw new SubscriptionError(`${label}을(를) 입력하세요.`);
  if (tooLong(text, LIMITS.text)) throw new SubscriptionError(tooLongMessage(label, LIMITS.text));
  return text;
}

function checkModule(module: string): ModuleCode {
  if (!isModuleCode(module)) throw new SubscriptionError("없는 모듈입니다.");
  return module;
}

// 운영사 처리는 운영사 명령(시스템 문맥)으로만 한다. 고객사 계정으로는 할 수 없다.
async function requireOperator(tx: Tx, action: string) {
  const actor = await currentActor(tx);
  if (actor?.kind !== "system") {
    throw new AccessDeniedError("운영사만 할 수 있습니다.", { action });
  }
}

// 새 기간이 같은 모듈의 다른 기간과 겹치는지
async function overlaps(
  tx: Tx,
  module: ModuleCode,
  start: string,
  end: string | null,
  exceptId?: string,
) {
  const rows = await tx
    .select()
    .from(moduleSubscriptions)
    .where(eq(moduleSubscriptions.module, module));
  return rows.some(
    (p) =>
      p.id !== exceptId &&
      (p.endDate === null || p.endDate >= start) &&
      (end === null || end >= p.startDate),
  );
}

// 빈 기간 목록에도 잠금이 필요하므로 고객사별로 등록·변경·취소를 직렬화한다.
async function lockPeriods(tx: Tx) {
  await lockTimeline(tx);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(app_tenant_id()::text || ':subscriptions', 0))`,
  );
}

async function getPeriod(tx: Tx, id: string) {
  const [period] = await tx
    .select()
    .from(moduleSubscriptions)
    .where(eq(moduleSubscriptions.id, id));
  if (!period) throw new SubscriptionError("없는 구독 기간입니다.");
  return period;
}

export type StartInput = {
  module: string;
  startDate: string;
  endDate?: string | null;
  // 새 기간은 버전 0 상태에서 한 번만 생성할 수 있다.
  expectedVersion?: number;
  // 근거(계약 번호 등)
  basis: string;
};

// 운영사: 모듈 켜기. 시작일은 오늘 또는 미래(예약).
export async function startSubscription(tx: Tx, input: StartInput) {
  await requireOperator(tx, "subscription.start");
  await lockPeriods(tx);
  if (input.expectedVersion !== undefined && input.expectedVersion !== 0)
    throw new SubscriptionError("구독 상태가 바뀌었습니다. 새로고침 후 다시 확인하세요.");
  const module = checkModule(input.module);
  checkDate(input.startDate, "시작일");
  const endDate = input.endDate || null;
  if (endDate) checkDate(endDate, "종료일");
  const basis = checkText(input.basis, "근거(계약 번호 등)");
  const today = await todayOf(tx);
  if (input.startDate < today) {
    throw new SubscriptionError(
      "시작일은 오늘 이후여야 합니다. 늦게 열었으면 종료일을 늘려 보정하세요.",
    );
  }
  if (endDate && endDate < input.startDate) {
    throw new SubscriptionError("종료일은 시작일 이후여야 합니다.");
  }
  if (await overlaps(tx, module, input.startDate, endDate)) {
    throw new SubscriptionError("같은 모듈의 다른 구독 기간과 겹칩니다.");
  }
  const id = crypto.randomUUID();
  await tx
    .insert(moduleSubscriptions)
    .values({ id, module, startDate: input.startDate, endDate, basis });
  await recordAudit(tx, {
    action: "subscription.start",
    targetType: "subscription",
    targetId: id,
    detail: { operator: true, module, startDate: input.startDate, endDate, basis },
  });
  // 구독 시작 이벤트: 그 모듈에만. 오늘 시작이면 바로, 예약이면 시작일 매일 처리에서 낸다.
  const tenant = await tx.execute(sql`select app_tenant_id() as id`);
  await recordEvents(tx, [
    {
      kind: "subscription",
      phase: "effective",
      subjectType: "tenant",
      subjectId: (tenant.rows[0] as { id: string }).id,
      changeId: id,
      effectiveDate: input.startDate,
      payload: { module, subscriptionId: id },
      onlyModule: module,
    },
  ]);
  await emitDue(tx, { today, changeId: id });
  return { id };
}

// 운영사: 종료일 변경(연장으로 실수 보정, 앞당겨 중도 해지, 비우면 해지할 때까지).
// 아직 끝나지 않은 기간만, 오늘 이후 날짜로만 바꾼다.
export async function changeEndDate(
  tx: Tx,
  input: {
    subscriptionId: string;
    endDate: string | null;
    reason: string;
    expectedVersion?: number;
  },
) {
  await requireOperator(tx, "subscription.end_change");
  await lockPeriods(tx);
  const reason = checkText(input.reason, "사유");
  const endDate = input.endDate || null;
  if (endDate) checkDate(endDate, "종료일");
  const period = await getPeriod(tx, input.subscriptionId);
  if (input.expectedVersion !== undefined && input.expectedVersion !== period.version)
    throw new SubscriptionError(
      "구독 기간이 다른 요청에서 바뀌었습니다. 새로고침 후 다시 확인하세요.",
    );
  const today = await todayOf(tx);
  if (period.endDate !== null && period.endDate < today) {
    throw new SubscriptionError("이미 끝난 기간은 바꿀 수 없습니다. 다시 쓰려면 새 기간을 여세요.");
  }
  if (endDate !== null && endDate < today) {
    throw new SubscriptionError("종료일은 오늘 이후로만 바꿀 수 있습니다.");
  }
  if (endDate !== null && endDate < period.startDate) {
    throw new SubscriptionError("종료일은 시작일 이후여야 합니다.");
  }
  if (await overlaps(tx, period.module, period.startDate, endDate, period.id)) {
    throw new SubscriptionError("같은 모듈의 다른 구독 기간과 겹칩니다.");
  }
  await tx
    .update(moduleSubscriptions)
    .set({ endDate, version: period.version + 1 })
    .where(
      and(eq(moduleSubscriptions.id, period.id), eq(moduleSubscriptions.version, period.version)),
    );
  await recordAudit(tx, {
    action: "subscription.end_change",
    targetType: "subscription",
    targetId: period.id,
    detail: {
      operator: true,
      module: period.module,
      before: period.endDate,
      after: endDate,
      reason,
    },
  });
}

// 운영사: 시작 전인 예약 취소(계약 무산 등)
export async function cancelReservation(
  tx: Tx,
  input: { subscriptionId: string; reason: string; expectedVersion?: number },
) {
  await requireOperator(tx, "subscription.cancel");
  await lockPeriods(tx);
  const reason = checkText(input.reason, "사유");
  const period = await getPeriod(tx, input.subscriptionId);
  if (input.expectedVersion !== undefined && input.expectedVersion !== period.version)
    throw new SubscriptionError(
      "구독 기간이 다른 요청에서 바뀌었습니다. 새로고침 후 다시 확인하세요.",
    );
  if (period.startDate <= (await todayOf(tx))) {
    throw new SubscriptionError(
      "이미 시작한 기간은 취소할 수 없습니다. 종료일을 앞당겨 해지하세요.",
    );
  }
  await tx.delete(moduleSubscriptions).where(eq(moduleSubscriptions.id, period.id));
  await voidScheduled(tx, period.id);
  await recordAudit(tx, {
    action: "subscription.cancel",
    targetType: "subscription",
    targetId: period.id,
    detail: {
      operator: true,
      module: period.module,
      startDate: period.startDate,
      endDate: period.endDate,
      basis: period.basis,
      reason,
    },
  });
}

// 그 날짜(기본 오늘, 고객사 시간대)에 이 모듈을 구독 중인가. 모든 역할이 쓸 수 있다.
export async function isSubscribed(tx: Tx, module: string, date?: string) {
  if (!isModuleCode(module)) return false;
  const on = date ?? (await todayOf(tx));
  const result = await tx.execute(sql`select app_module_subscribed(${module}, ${on}::date) as ok`);
  return (result.rows[0] as { ok: boolean }).ok;
}

// 오늘(고객사 시간대) 구독 중인 업무 모듈. 모든 역할이 쓸 수 있다(공통 메뉴, 1-1).
export async function subscribedModules(tx: Tx): Promise<ModuleCode[]> {
  const on = await todayOf(tx);
  const found: ModuleCode[] = [];
  for (const m of MODULES) {
    if (await isSubscribed(tx, m.code, on)) found.push(m.code);
  }
  return found;
}

// 각 모듈의 화면·API가 먼저 부른다(PRD 14.4-14 기능 막기). 적용은 1단계 모듈부터.
export async function requireSubscribed(tx: Tx, module: string) {
  if (!(await isSubscribed(tx, module))) throw new SubscriptionError(NOT_SUBSCRIBED);
}

// 구독 기간 목록(운영사 명령, 시스템 관리자 조회에서 씀)
export async function listPeriods(tx: Tx) {
  return tx
    .select()
    .from(moduleSubscriptions)
    .orderBy(asc(moduleSubscriptions.module), asc(moduleSubscriptions.startDate));
}

// 모듈의 아직 끝나지 않은 기간(운영사 명령에서 모듈 이름으로 고를 때)
export async function openPeriods(tx: Tx, module: ModuleCode) {
  const today = await todayOf(tx);
  return tx
    .select()
    .from(moduleSubscriptions)
    .where(
      and(
        eq(moduleSubscriptions.module, module),
        sql`(${moduleSubscriptions.endDate} is null or ${moduleSubscriptions.endDate} >= ${today})`,
      ),
    )
    .orderBy(asc(moduleSubscriptions.startDate));
}

// 시스템 관리자: 자기 회사 구독 현황(모듈별 오늘 구독 여부와 기간)
export async function subscriptionStatus(tx: Tx, date?: string) {
  await requirePermission(tx, "admin", { action: "subscription.view" });
  const on = date ?? (await todayOf(tx));
  const periods = await listPeriods(tx);
  return {
    date: on,
    alwaysIncluded: [...ALWAYS_INCLUDED],
    modules: MODULES.map((m) => {
      const mine = periods.filter((p) => p.module === m.code);
      return {
        module: m.code,
        label: moduleLabel(m.code),
        subscribed: mine.some((p) => p.startDate <= on && (p.endDate === null || p.endDate >= on)),
        periods: mine.map((p) => ({
          id: p.id,
          startDate: p.startDate,
          endDate: p.endDate,
          basis: p.basis,
        })),
      };
    }),
  };
}
