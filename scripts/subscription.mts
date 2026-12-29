// 운영사 명령: 구독 켜기·종료일 변경·예약 취소, 크레딧 내역 확인·바로잡기(PRD 14.4-14).
// 개발 PC·운영 서버에서만 실행한다. 인터넷에 열린 API는 만들지 않는다.
//
// 사용: npm run subscription -- <명령> <고객사 ID> ...
//   목록      <고객사 ID>
//   켜기      <고객사 ID> <모듈> <시작일> [종료일] --근거 "계약 C-001"
//   종료일    <고객사 ID> <모듈 또는 구독 ID> <새 종료일 | 없음> --사유 "개통 3일 지연 보정"
//   취소      <고객사 ID> <모듈 또는 구독 ID> --사유 "계약 무산"
//   크레딧    <고객사 ID> [달 2026-11]
//   바로잡기  <고객사 ID> <사용 기록 ID> <뺄 크레딧> --사유 "중복 기록 정정"
// 모듈은 코드(hris) 또는 이름(근태·휴가, 근태휴가)으로 적는다.
import { sql } from "drizzle-orm";
import { type Db, openDb, type Tx } from "@/db/client";
import { AccessDeniedError, withContext } from "@/modules/auth";
import {
  ALWAYS_INCLUDED,
  cancelReservation,
  changeEndDate,
  correctCreditUsage,
  creditMonthlyTotals,
  findModule,
  listCreditUsages,
  MODULES,
  moduleLabel,
  openPeriods,
  SubscriptionError,
  startSubscription,
  subscriptionStatus,
} from "@/modules/subscription";

const USAGE = `사용: npm run subscription -- <명령> <고객사 ID> ...
  목록      <고객사 ID>
  켜기      <고객사 ID> <모듈> <시작일> [종료일] --근거 "계약 번호 등"
  종료일    <고객사 ID> <모듈 또는 구독 ID> <새 종료일 | 없음> --사유 "..."
  취소      <고객사 ID> <모듈 또는 구독 ID> --사유 "..."   (시작 전 예약만)
  크레딧    <고객사 ID> [달 2026-11]
  바로잡기  <고객사 ID> <사용 기록 ID> <뺄 크레딧> --사유 "..."
모듈: ${MODULES.map((m) => `${m.code}(${m.label})`).join(", ")}
항상 포함(켜고 끌 수 없음): ${ALWAYS_INCLUDED.join(", ")}`;

class UsageError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --근거/--basis, --사유/--reason 값을 빼고 나머지 인수를 돌려준다
function parse(argv: string[]) {
  const rest: string[] = [];
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = {
        "--근거": "basis",
        "--basis": "basis",
        "--사유": "reason",
        "--reason": "reason",
      }[arg];
      if (!key) throw new UsageError(`알 수 없는 옵션입니다: ${arg}`);
      options[key] = argv[i + 1] ?? "";
      i += 1;
    } else {
      rest.push(arg);
    }
  }
  return { rest, options };
}

function moduleOf(input: string | undefined) {
  const found = findModule(input ?? "");
  if (found === "always") {
    throw new UsageError(`${input}은(는) 항상 포함된 공통 기능이라 켜고 끌 수 없습니다.`);
  }
  if (!found) throw new UsageError(`없는 모듈입니다: ${input ?? ""}`);
  return found;
}

// 모듈 이름이면 아직 끝나지 않은 기간이 하나일 때 그 기간, 구독 ID면 그대로
async function periodId(tx: Tx, input: string | undefined) {
  if (input && UUID.test(input)) return input;
  const module = moduleOf(input);
  const periods = await openPeriods(tx, module);
  if (periods.length === 0)
    throw new UsageError(`${moduleLabel(module)}에 진행 중이거나 예약된 기간이 없습니다.`);
  if (periods.length > 1) {
    throw new UsageError(
      `${moduleLabel(module)}에 기간이 여러 개입니다. 구독 ID로 지정하세요:\n${periods
        .map((p) => `  ${p.id}  ${p.startDate} ~ ${p.endDate ?? "해지할 때까지"}`)
        .join("\n")}`,
    );
  }
  return periods[0].id;
}

async function printStatus(tx: Tx) {
  const status = await subscriptionStatus(tx);
  console.log(`오늘(${status.date}) 구독 현황`);
  console.log(`  항상 포함: ${status.alwaysIncluded.join(", ")}`);
  for (const m of status.modules) {
    console.log(`  ${m.subscribed ? "●" : "○"} ${m.label} (${m.module})`);
    for (const p of m.periods) {
      console.log(
        `      ${p.startDate} ~ ${p.endDate ?? "해지할 때까지"}  근거: ${p.basis}  ID ${p.id}`,
      );
    }
  }
}

async function run(
  db: Db,
  command: string,
  tenantId: string,
  args: string[],
  options: Record<string, string>,
) {
  const tenant = await db.execute(sql`select name from tenants where id = ${tenantId}::uuid`);
  if (tenant.rows.length === 0) throw new UsageError("없는 고객사입니다.");
  console.log(`고객사: ${(tenant.rows[0] as { name: string }).name} (${tenantId})`);
  const op = <T,>(fn: (tx: Tx) => Promise<T>) => withContext(db, tenantId, { kind: "system" }, fn);

  switch (command) {
    case "목록":
    case "list":
      await op(printStatus);
      return;
    case "켜기":
    case "on": {
      const { registerAttendanceEventSubscriber } = await import("@/modules/attendance");
      registerAttendanceEventSubscriber();
      const [module, startDate, endDate] = args;
      if (!startDate) throw new UsageError("시작일을 적으세요.");
      const { id } = await op((tx) =>
        startSubscription(tx, {
          module: moduleOf(module),
          startDate,
          endDate: endDate ?? null,
          basis: options.basis ?? "",
        }),
      );
      console.log(`켰습니다. 구독 ID ${id}`);
      await op(printStatus);
      return;
    }
    case "종료일":
    case "end": {
      const [target, value] = args;
      if (!value) throw new UsageError('새 종료일(또는 "없음")을 적으세요.');
      const endDate = value === "없음" || value === "none" ? null : value;
      await op(async (tx) =>
        changeEndDate(tx, {
          subscriptionId: await periodId(tx, target),
          endDate,
          reason: options.reason ?? "",
        }),
      );
      console.log("종료일을 바꿨습니다.");
      await op(printStatus);
      return;
    }
    case "취소":
    case "cancel": {
      const [target] = args;
      await op(async (tx) =>
        cancelReservation(tx, {
          subscriptionId: await periodId(tx, target),
          reason: options.reason ?? "",
        }),
      );
      console.log("예약을 취소했습니다.");
      await op(printStatus);
      return;
    }
    case "크레딧":
    case "credits": {
      const [month] = args;
      await op(async (tx) => {
        console.log("월별 합계");
        for (const t of await creditMonthlyTotals(tx)) {
          console.log(
            `  ${t.month} ${t.label}: 합계 ${t.total} (사용 ${t.count}건 ${t.used}, 바로잡기 ${t.corrected})`,
          );
        }
        console.log(`건별${month ? ` (${month})` : ""}`);
        for (const r of await listCreditUsages(tx, { month })) {
          const who = r.kind === "use" ? (r.userEmail ?? "") : `바로잡기: ${r.reason}`;
          console.log(`  ${r.id}  ${r.month} ${r.label} ${r.feature} ${r.credits}  ${who}`);
        }
      });
      return;
    }
    case "바로잡기":
    case "fix": {
      const [usageId, credits] = args;
      if (!usageId || !UUID.test(usageId)) throw new UsageError("사용 기록 ID를 적으세요.");
      const { id } = await op((tx) =>
        correctCreditUsage(tx, { usageId, credits: Number(credits), reason: options.reason ?? "" }),
      );
      console.log(`바로잡았습니다. 기록 ID ${id}`);
      return;
    }
    default:
      throw new UsageError(`알 수 없는 명령입니다: ${command}`);
  }
}

let exitCode = 0;
const [command, tenantId, ...argv] = process.argv.slice(2);
if (!command || !tenantId || !UUID.test(tenantId)) {
  console.error(USAGE);
  process.exit(1);
}
const handle = openDb();
try {
  const { rest, options } = parse(argv);
  await run(handle.db, command, tenantId, rest, options);
} catch (error) {
  exitCode = 1;
  if (
    error instanceof UsageError ||
    error instanceof SubscriptionError ||
    error instanceof AccessDeniedError
  ) {
    console.error(error.message);
  } else {
    console.error("처리하지 못했습니다(운영자 확인 필요):", error);
  }
} finally {
  await handle.close();
}
process.exit(exitCode);
