// 운영사 명령: 고객사 개통·목록(PRD 4.3, 14.4-15).
// 개발 PC·운영 서버에서만 실행한다. 운영 모드에서도 실행된다. 인터넷에 열린 API는 만들지 않는다.
//
// 사용: npm run tenant -- <명령> ...
//   개통  --이름 "회사명" --관리자 이메일 [--시간대 Asia/Seoul]
//         [--모듈 hris,hr_ops --시작일 2026-11-01 --근거 "계약 C-001"] [--확인]
//   목록
// 모듈은 코드(hris) 또는 이름(근태·휴가, 근태휴가)으로 적고 쉼표로 나눈다.
import { loadEnv } from "@/config/env";
import { createDb } from "@/db/client";
import { AccessDeniedError, AuthError, dispatchAccountLink } from "@/modules/auth";
import {
  listTenants,
  OperatorError,
  openTenant,
  prepareFirstAdminInvite,
} from "@/modules/operator";
import {
  ALWAYS_INCLUDED,
  findModule,
  MODULES,
  moduleLabel,
  SubscriptionError,
} from "@/modules/subscription";

const USAGE = `사용: npm run tenant -- <명령> ...
  개통  --이름 "회사명" --관리자 이메일 [--시간대 Asia/Seoul]
        [--모듈 hris,hr_ops --시작일 2026-11-01 --근거 "계약 번호 등"] [--확인]
        (같은 이름 고객사가 이미 있으면 --확인을 붙여야 만듭니다)
  초대재전송 --고객사 <ID>
  목록
모듈: ${MODULES.map((m) => `${m.code}(${m.label})`).join(", ")}
항상 포함(켜고 끌 수 없음): ${ALWAYS_INCLUDED.join(", ")}`;

class UsageError extends Error {}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const VALUE_OPTIONS: Record<string, string> = {
  "--이름": "name",
  "--name": "name",
  "--관리자": "admin",
  "--admin": "admin",
  "--시간대": "timezone",
  "--timezone": "timezone",
  "--모듈": "modules",
  "--modules": "modules",
  "--시작일": "start",
  "--start": "start",
  "--근거": "basis",
  "--basis": "basis",
  "--고객사": "tenantId",
};
const FLAG_OPTIONS: Record<string, string> = { "--확인": "confirm", "--confirm": "confirm" };

function parse(argv: string[]) {
  const options: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (FLAG_OPTIONS[arg]) {
      flags.add(FLAG_OPTIONS[arg]);
    } else if (VALUE_OPTIONS[arg]) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError(`${arg} 뒤에 값을 적으세요.`);
      }
      options[VALUE_OPTIONS[arg]] = value;
      i += 1;
    } else {
      throw new UsageError(`알 수 없는 옵션입니다: ${arg}`);
    }
  }
  return { options, flags };
}

function moduleCodes(input: string | undefined) {
  if (!input) return [];
  return input
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean)
    .map((m) => {
      const found = findModule(m);
      if (found === "always") {
        throw new UsageError(`${m}은(는) 항상 포함된 공통 기능이라 켜고 끌 수 없습니다.`);
      }
      if (!found) throw new UsageError(`없는 모듈입니다: ${m}`);
      return found;
    });
}

async function open(db: ReturnType<typeof createDb>["db"], argv: string[]) {
  const { options, flags } = parse(argv);
  if (!options.name) throw new UsageError("--이름을 적으세요.");
  if (!options.admin) throw new UsageError("--관리자(첫 시스템 관리자 이메일)를 적으세요.");
  const result = await openTenant(db, {
    name: options.name,
    adminEmail: options.admin,
    timezone: options.timezone,
    modules: moduleCodes(options.modules),
    startDate: options.start,
    basis: options.basis,
    confirmDuplicateName: flags.has("confirm"),
  });
  let delivery: "sent" | "mocked";
  try {
    delivery = await dispatchAccountLink({
      email: result.adminEmail,
      token: result.inviteToken,
      purpose: "invite",
    });
  } catch {
    console.log("개통은 완료했지만 초대 메일은 보내지 못했습니다.");
    console.log("운영 환경 메일 설정을 확인한 뒤 초대재전송 명령을 사용하세요.");
    console.log(`  고객사 ID: ${result.tenantId}`);
    process.exitCode = 1;
    return;
  }
  console.log("개통했습니다.");
  console.log(`  고객사 ID: ${result.tenantId}`);
  console.log(`  첫 시스템 관리자: ${result.adminEmail}`);
  console.log(
    `  구독: ${result.modules.length ? `${result.modules.map(moduleLabel).join(", ")} (${options.start}부터)` : "없음"}`,
  );
  console.log(
    delivery === "mocked"
      ? "  개발용 mock: 실제 메일은 보내지 않았습니다."
      : "  첫 관리자 초대 메일을 보냈습니다.",
  );
}

async function resendFirstAdminInvite(db: ReturnType<typeof createDb>["db"], argv: string[]) {
  const { options } = parse(argv);
  if (!options.tenantId || !UUID.test(options.tenantId)) {
    throw new UsageError("초대재전송에는 --고객사 <UUID>를 입력하세요.");
  }
  const issued = await prepareFirstAdminInvite(db, options.tenantId);
  try {
    const delivery = await dispatchAccountLink({
      email: issued.email,
      token: issued.token,
      purpose: "invite",
    });
    console.log(
      delivery === "mocked"
        ? "개발용 mock: 실제 메일은 보내지 않았습니다."
        : "첫 관리자 초대 메일을 보냈습니다.",
    );
  } catch {
    console.error("초대 메일을 보내지 못했습니다. 설정을 확인한 뒤 다시 시도하세요.");
    process.exitCode = 1;
  }
}

async function list(db: ReturnType<typeof createDb>["db"]) {
  const tenants = await listTenants(db);
  if (tenants.length === 0) {
    console.log("고객사가 없습니다.");
    return;
  }
  console.log(`고객사 ${tenants.length}곳 (숫자·설정만 표시)`);
  for (const t of tenants) {
    console.log(`- ${t.name}  [${t.status}]`);
    console.log(`    ID ${t.tenantId}  개통일 ${t.openedOn}  시간대 ${t.timezone}`);
    console.log(`    구독 중(${t.today}): ${t.modules.length ? t.modules.join(", ") : "없음"}`);
    console.log(
      `    재직 ${t.headcount}명(휴직 포함)  계정 ${t.accounts}개  이번 달 AI 크레딧 ${t.creditsThisMonth}`,
    );
  }
}

const [command, ...argv] = process.argv.slice(2);
if (!command) {
  console.error(USAGE);
  process.exit(1);
}
let exitCode = 0;
const { client, db } = createDb(loadEnv().pgliteDataDir);
try {
  switch (command) {
    case "개통":
    case "open":
      await open(db, argv);
      break;
    case "목록":
    case "list":
      if (argv.length > 0) throw new UsageError(`알 수 없는 옵션입니다: ${argv[0]}`);
      await list(db);
      break;
    case "초대재전송":
    case "resend-invite":
      await resendFirstAdminInvite(db, argv);
      break;
    default:
      throw new UsageError(`알 수 없는 명령입니다: ${command}\n${USAGE}`);
  }
} catch (error) {
  exitCode = 1;
  if (
    error instanceof UsageError ||
    error instanceof OperatorError ||
    error instanceof SubscriptionError ||
    error instanceof AuthError ||
    error instanceof AccessDeniedError
  ) {
    const opening = command === "개통" || command === "open";
    console.error(opening ? `개통하지 않았습니다: ${error.message}` : error.message);
  } else {
    console.error("처리하지 못했습니다(운영자 확인 필요):", error);
  }
} finally {
  await client.close();
}
process.exit(exitCode);
