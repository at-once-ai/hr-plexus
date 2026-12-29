// 환경변수는 이 파일에서만 읽는다(PRD 14.4-13). 비밀값과 환경마다 다른 설정은 코드에 넣지 않는다.
// 오류에는 변수 이름만 담고 값은 담지 않는다. 변수 목록과 설명은 .env.example에 있다.

export class EnvError extends Error {
  constructor(readonly names: string[]) {
    super(`환경변수 설정이 필요합니다: ${names.join(", ")} (.env.example 참고)`);
    this.name = "EnvError";
  }
}

type Source = Record<string, string | undefined>;

export function helpdeskModelConfig(source: Source = process.env) {
  const mode = source.HELPDESK_MODEL_MODE?.trim() || (isProduction(source) ? "disabled" : "mock");
  if (mode !== "mock" && mode !== "disabled")
    throw new EnvError(["HELPDESK_MODEL_MODE (mock/disabled만 허용)"]);
  return {
    mode,
    provider: "openai",
    model: "gpt-5.4-mini-2026-03-17",
    reasoning: "none",
    store: false,
    version: "helpdesk-mock-v1",
    maxInputTokens: 8000,
    maxOutputTokens: 1000,
  } as const;
}

// 유료 평가 명령 전용(PRD 14.13-16). 앱이 읽는 .env.local이 아니라 별도 파일로만 넣는다.
// 키가 있어도 스위치가 없으면 실행하지 않으며 CI와 운영에서는 쓸 수 없다.
export function aiEvaluationKey(source: Source = process.env): string {
  if (isProduction(source) || source.CI) throw new EnvError(["AI_EVALUATION_KEY (개발 PC 전용)"]);
  if (source.AI_EVALUATION_MODE !== "openai") throw new EnvError(["AI_EVALUATION_MODE"]);
  const key = source.AI_EVALUATION_KEY ?? "";
  if (!/^sk-[A-Za-z0-9_-]{20,300}$/.test(key)) throw new EnvError(["AI_EVALUATION_KEY"]);
  return key;
}

export function helpdeskRequestKey(source: Source = process.env) {
  const value = source.HELPDESK_REQUEST_HMAC_KEY ?? "";
  if (
    !/^[A-Za-z0-9+/]{43}=$/.test(value) ||
    Buffer.from(value, "base64").length !== 32 ||
    Buffer.from(value, "base64").toString("base64") !== value
  )
    throw new EnvError(["HELPDESK_REQUEST_HMAC_KEY"]);
  return Buffer.from(value, "base64");
}

export function helpdeskKeyDbPath(source: Source = process.env) {
  if (!source.PGLITE_DATA_DIR?.trim()) throw new EnvError(["PGLITE_DATA_DIR (키 도구 대상 필수)"]);
  return loadEnv(source).pgliteDataDir;
}

export function helpdeskKeyDbEnv(source: Source = process.env): Env {
  if (!source.DATABASE_URL?.trim() && !source.PGLITE_DATA_DIR?.trim()) {
    throw new EnvError(["DATABASE_URL 또는 PGLITE_DATA_DIR (키 도구 대상 필수)"]);
  }
  return loadEnv(source);
}

// 규정/문의 암호화 키는 인사기록카드·운영사 인증 키와 분리한다(PRD14.12).
export function helpdeskKeys(source: Source = process.env): RecordKeys {
  try {
    return recordKeys({
      HRIS_ACTIVE_KEY_VERSION: source.HELPDESK_ACTIVE_KEY_VERSION,
      HRIS_ENCRYPTION_KEYS: source.HELPDESK_ENCRYPTION_KEYS,
    });
  } catch {
    throw new EnvError(["HELPDESK_ACTIVE_KEY_VERSION", "HELPDESK_ENCRYPTION_KEYS"]);
  }
}

// 운영사 키는 HRIS와 별도 변수/키 수명으로 관리한다(PRD14.11).
export function operatorKeys(source: Source = process.env): RecordKeys {
  try {
    return recordKeys({
      HRIS_ACTIVE_KEY_VERSION: source.OPERATOR_ACTIVE_KEY_VERSION,
      HRIS_ENCRYPTION_KEYS: source.OPERATOR_ENCRYPTION_KEYS,
    });
  } catch {
    throw new EnvError(["OPERATOR_ACTIVE_KEY_VERSION", "OPERATOR_ENCRYPTION_KEYS"]);
  }
}

// 전자계약 본문은 기존 HRIS/운영사/헬프데스크 키와 별도 수명으로 관리한다.
export function econtractKeys(source: Source = process.env): RecordKeys {
  try {
    return recordKeys({
      HRIS_ACTIVE_KEY_VERSION: source.ECONTRACT_ACTIVE_KEY_VERSION,
      HRIS_ENCRYPTION_KEYS: source.ECONTRACT_ENCRYPTION_KEYS,
    });
  } catch {
    throw new EnvError(["ECONTRACT_ACTIVE_KEY_VERSION", "ECONTRACT_ENCRYPTION_KEYS"]);
  }
}

// 고객사 계정의 2단계 인증 비밀은 계약 본문·운영사 키와 분리한다(PRD 5.8 T7).
export function accountKeys(source: Source = process.env): RecordKeys {
  try {
    return recordKeys({
      HRIS_ACTIVE_KEY_VERSION: source.ACCOUNT_ACTIVE_KEY_VERSION,
      HRIS_ENCRYPTION_KEYS: source.ACCOUNT_ENCRYPTION_KEYS,
    });
  } catch {
    throw new EnvError(["ACCOUNT_ACTIVE_KEY_VERSION", "ACCOUNT_ENCRYPTION_KEYS"]);
  }
}

// 서명 직전 휴대폰 본인인증. 업체를 정하기 전에는 시험용(mock)뿐이며 운영 기본은 차단이다.
export function identityCheckMode(source: Source = process.env): "mock" | "disabled" {
  const mode =
    source.ECONTRACT_IDENTITY_MODE?.trim() || (isProduction(source) ? "disabled" : "mock");
  if (mode !== "mock" && mode !== "disabled")
    throw new EnvError(["ECONTRACT_IDENTITY_MODE (mock/disabled만 허용)"]);
  // 시험용 인증으로 실제 계약이 체결되지 않게 한다.
  if (mode === "mock" && isProduction(source))
    throw new EnvError(["ECONTRACT_IDENTITY_MODE (운영에서는 disabled만 허용)"]);
  return mode;
}

// 전자계약 카카오톡 알림톡 발송(D8). 발송 업체 가입과 카카오 심사 전에는 시험용(mock)뿐이며 운영 기본은 차단이다.
export function kakaoDeliveryMode(source: Source = process.env): "mock" | "disabled" {
  const mode = source.ECONTRACT_KAKAO_MODE?.trim() || (isProduction(source) ? "disabled" : "mock");
  if (mode !== "mock" && mode !== "disabled")
    throw new EnvError(["ECONTRACT_KAKAO_MODE (mock/disabled만 허용)"]);
  if (mode === "mock" && isProduction(source))
    throw new EnvError(["ECONTRACT_KAKAO_MODE (운영에서는 disabled만 허용)"]);
  return mode;
}

// 채용 페이지의 지원 접수(PRD 5.2 B12). 자동 삭제(2-3e)와 법무 확인 전에는 운영에서 열 수 없다.
export function atsApplyMode(source: Source = process.env): "mock" | "disabled" {
  const mode = source.ATS_APPLY_MODE?.trim() || (isProduction(source) ? "disabled" : "mock");
  if (mode !== "mock" && mode !== "disabled")
    throw new EnvError(["ATS_APPLY_MODE (mock/disabled만 허용)"]);
  if (mode === "mock" && isProduction(source))
    throw new EnvError(["ATS_APPLY_MODE (운영에서는 disabled만 허용)"]);
  return mode;
}

const SECRET32 = /^[A-Za-z0-9+/]{43}=$/;
const isSecret32 = (value: string) =>
  SECRET32.test(value) && Buffer.from(value, "base64").toString("base64") === value;

// 지원서 전용 키(R14). 다른 모듈 키와 분리한다. lookup은 중복 지원과 접수 횟수 확인용 HMAC 키이다.
export function atsKeys(source: Source = process.env): RecordKeys & { lookup: Buffer } {
  try {
    const lookup = source.ATS_LOOKUP_KEY ?? "";
    if (!isSecret32(lookup)) throw new Error();
    return {
      ...recordKeys({
        HRIS_ACTIVE_KEY_VERSION: source.ATS_ACTIVE_KEY_VERSION,
        HRIS_ENCRYPTION_KEYS: source.ATS_ENCRYPTION_KEYS,
      }),
      lookup: Buffer.from(lookup, "base64"),
    };
  } catch {
    throw new EnvError(["ATS_ACTIVE_KEY_VERSION", "ATS_ENCRYPTION_KEYS", "ATS_LOOKUP_KEY"]);
  }
}

// 접속 주소를 알려 주는 신뢰 프록시의 토큰. 없으면 모든 접속을 한 곳으로 세어 더 엄격하게 막는다.
export function atsProxyToken(source: Source = process.env): string | null {
  const value = source.ATS_PROXY_TOKEN?.trim() ?? "";
  if (!value) return null;
  if (!isSecret32(value)) throw new EnvError(["ATS_PROXY_TOKEN"]);
  return value;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const SUPPORT_EMAIL_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

// 외부 고객지원 포털 주소는 https:// 만 허용한다(1-9 S2). javascript:/http:/자격정보/제어문자/공백/길이 초과를 차단한다.
export function parseSafeSupportUrl(value: string | null | undefined): string | null {
  if (!value || hasControlChar(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed) || !/^https:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return null;
    if (!url.hostname || url.username || url.password) return null;
    if (url.href.length > 2048) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function parseSafeSupportEmail(value: string | null | undefined): string | null {
  if (!value || hasControlChar(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 254 || trimmed.includes("..")) return null;
  if (!SUPPORT_EMAIL_PATTERN.test(trimmed)) return null;
  return trimmed;
}

// 1-9 고객센터 외부 연결 설정(S2). 미설정이면 안내 모드로 동작하고 잘못된 형식은 거부한다.
export function supportConfig(source: Source = process.env): {
  portalUrl: string | null;
  email: string | null;
} {
  const rawUrl = source.SUPPORT_PORTAL_URL ?? "";
  const rawEmail = source.SUPPORT_EMAIL ?? "";
  const invalid: string[] = [];
  let portalUrl: string | null = null;
  let email: string | null = null;
  if (rawUrl.trim() || hasControlChar(rawUrl)) {
    portalUrl = parseSafeSupportUrl(rawUrl);
    if (!portalUrl) invalid.push("SUPPORT_PORTAL_URL (https:// 주소만 허용)");
  }
  if (rawEmail.trim() || hasControlChar(rawEmail)) {
    email = parseSafeSupportEmail(rawEmail);
    if (!email) invalid.push("SUPPORT_EMAIL (이메일 형식 오류)");
  }
  if (invalid.length > 0) throw new EnvError(invalid);
  return { portalUrl, email };
}

export function operatorNetworkConfig(source: Source = process.env) {
  const names = ["OPERATOR_PROXY_TOKEN", "OPERATOR_RATE_LIMIT_KEY"] as const;
  const values = names.map((name) => source[name] ?? "");
  if (
    !values.every(
      (s) =>
        /^[A-Za-z0-9+/]{43}=$/.test(s) &&
        Buffer.from(s, "base64").length === 32 &&
        Buffer.from(s, "base64").toString("base64") === s,
    )
  )
    throw new EnvError([...names]);
  return { proxyToken: values[0], rateKey: Buffer.from(values[1], "base64") };
}

export function operatorOrigin(source: Source = process.env): string | null {
  const value = source.OPERATOR_ORIGIN;
  if (!value) {
    if (isProduction(source)) throw new EnvError(["OPERATOR_ORIGIN"]);
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value) throw new Error();
    return url.origin;
  } catch {
    throw new EnvError(["OPERATOR_ORIGIN"]);
  }
}

export type EmailDeliveryMode = "mock" | "ses" | "disabled";

export function emailDeliveryConfig(source: Source = process.env) {
  const production = isProduction(source);
  const rawMode = source.EMAIL_DELIVERY_MODE?.trim() || (production ? "disabled" : "mock");
  if (rawMode !== "mock" && rawMode !== "ses" && rawMode !== "disabled") {
    throw new EnvError(["EMAIL_DELIVERY_MODE(형식 오류)"]);
  }
  // 개발·시험은 설정값이나 로컬 AWS 자격 증명과 무관하게 실제 SES 전송을 허용하지 않는다.
  if (rawMode === "ses" && !production) {
    throw new EnvError(["EMAIL_DELIVERY_MODE(SES는 운영 환경 전용)"]);
  }
  const from = source.EMAIL_FROM?.trim() ?? "";
  const appOrigin = source.APP_ORIGIN?.trim() || "http://localhost:3000";
  if (rawMode === "ses") {
    if (!from) throw new EnvError(["EMAIL_FROM"]);
    try {
      const url = new URL(appOrigin);
      if (url.origin !== appOrigin || (production && url.protocol !== "https:")) throw new Error();
    } catch {
      throw new EnvError(["APP_ORIGIN(형식 오류)"]);
    }
  }
  return {
    mode: rawMode as EmailDeliveryMode,
    from,
    appOrigin,
    region: "ap-northeast-2" as const,
  };
}

export function certificateVerificationConfig(source: Source = process.env) {
  const proxyToken = source.CERTIFICATE_VERIFY_PROXY_TOKEN ?? "";
  const rate = source.CERTIFICATE_RATE_LIMIT_KEY ?? "";
  if (
    ![proxyToken, rate].every(
      (s) =>
        /^[A-Za-z0-9+/]{43}=$/.test(s) &&
        Buffer.from(s, "base64").length === 32 &&
        Buffer.from(s, "base64").toString("base64") === s,
    )
  )
    throw new EnvError(["CERTIFICATE_VERIFY_PROXY_TOKEN", "CERTIFICATE_RATE_LIMIT_KEY"]);
  return { proxyToken, rateKey: Buffer.from(rate, "base64") };
}

// 근태 IP 기반 체크 제한(2-1a A3, 선택): IP 제한을 켠 고객사에서만 신뢰 프록시 토큰을 요구한다.
export function attendanceProxyConfig(source: Source = process.env): { proxyToken: string } | null {
  const raw = source.ATTENDANCE_PROXY_TOKEN?.trim() ?? "";
  if (!raw) return null;
  if (
    !/^[A-Za-z0-9+/]{43}=$/.test(raw) ||
    Buffer.from(raw, "base64").length !== 32 ||
    Buffer.from(raw, "base64").toString("base64") !== raw
  ) {
    throw new EnvError(["ATTENDANCE_PROXY_TOKEN"]);
  }
  return { proxyToken: raw };
}

// 출퇴근 위치 확인(2-1e L7). 위치정보 사업 등록·신고 여부를 확인하기 전에는 운영에서 켜지 않는다(기본 꺼짐).
export function attendanceLocationEnabled(source: Source = process.env): boolean {
  const mode =
    source.ATTENDANCE_LOCATION_MODE?.trim() || (isProduction(source) ? "disabled" : "enabled");
  if (mode !== "enabled" && mode !== "disabled")
    throw new EnvError(["ATTENDANCE_LOCATION_MODE (enabled/disabled만 허용)"]);
  return mode === "enabled";
}

export type RecordKeys = { active: string; keys: Map<string, Buffer> };
export function recordKeys(source: Source = process.env): RecordKeys {
  try {
    const active = source.HRIS_ACTIVE_KEY_VERSION ?? "";
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(active)) throw new Error();
    const input: unknown = JSON.parse(source.HRIS_ENCRYPTION_KEYS ?? "");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
    const keys = new Map<string, Buffer>();
    for (const [version, value] of Object.entries(input)) {
      if (
        !/^[a-zA-Z0-9_-]{1,40}$/.test(version) ||
        typeof value !== "string" ||
        !/^[A-Za-z0-9+/]{43}=$/.test(value)
      )
        throw new Error();
      const key = Buffer.from(value, "base64");
      if (key.length !== 32 || key.toString("base64") !== value) throw new Error();
      keys.set(version, key);
    }
    if (!keys.has(active) || keys.size > 20) throw new Error();
    return { active, keys };
  } catch {
    throw new EnvError(["HRIS_ENCRYPTION_KEYS", "HRIS_ACTIVE_KEY_VERSION"]);
  }
}

export function postgresTestUrl(source: Source = process.env) {
  if (!source.POSTGRES_TEST_URL) throw new EnvError(["POSTGRES_TEST_URL"]);
  const url = new URL(source.POSTGRES_TEST_URL);
  if (url.pathname !== "/hr_plexus_test")
    throw new EnvError(["POSTGRES_TEST_URL (시험 전용 DB 필요)"]);
  return url.href;
}

// pg_dump/pg_restore 실행 시 비밀번호를 OS 인자 목록에 노출하지 않고 PGPASSWORD 환경변수로 분리 전달한다(1-10 O4).
export function pgToolConnection(
  rawUrl: string,
  source: NodeJS.ProcessEnv = process.env,
): { cleanUrl: string; env: NodeJS.ProcessEnv } {
  const parsed = new URL(rawUrl);
  const urlPassword = parsed.password ? decodeURIComponent(parsed.password) : "";
  parsed.password = "";
  const env: NodeJS.ProcessEnv = { ...source };
  if (urlPassword) env.PGPASSWORD = urlPassword;
  return { cleanUrl: parsed.href, env };
}

// 개발 PC 기본값: 로컬 개발 DB(PGlite) 위치
const DEV_DATA_DIR = "./.data/pglite";
// 운영 비밀번호 해시 비용(PRD 14.4-13). 테스트만 BCRYPT_COST로 낮출 수 있다
const PRODUCTION_BCRYPT_COST = 12;
const DEFAULT_POOL_MAX = 10;
const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SSL_MODES = new Set<DatabaseSslMode>(["verify-full", "require", "disable"]);
// pg ConnectionParameters가 URL 쿼리에서 Pool 옵션을 덮어쓰지 못하도록 위험 쿼리 키를 모두 거부한다.
const FORBIDDEN_PG_QUERY_KEYS = new Set([
  "ssl",
  "host",
  "hostaddr",
  "port",
  "user",
  "password",
  "database",
  "dbname",
  "uselibpqcompat",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "sslcrl",
  "sslpassword",
  "sslnegotiation",
  "statement_timeout",
  "options",
]);

export type DatabaseSslMode = "verify-full" | "require" | "disable";

export type PostgresConfig = {
  host: string;
  port: number;
  database: string;
  user: string | undefined;
  password: string | undefined;
  isLoopback: boolean;
  sslMode: DatabaseSslMode;
  caCert: string | null;
  poolMax: number;
  statementTimeoutMs: number;
};

// 운영 환경에 남아 있으면 안 되는 개발·시험 전용 환경변수를 찾는다(1-10 O3). 값은 반환하지 않는다.
export function forbiddenProdEnvVars(source: Source = process.env): string[] {
  const names = ["AI_EVALUATION_KEY", "AI_EVALUATION_MODE", "POSTGRES_TEST_URL"] as const;
  return names.filter((name) => Boolean(source[name]?.trim()));
}

export function isProduction(source: Source = process.env) {
  return source.NODE_ENV === "production";
}

export type Env = {
  production: boolean;
  // 로컬 PGlite 데이터 위치
  pgliteDataDir: string;
  // 실제 PostgreSQL 설정(DATABASE_URL이 있을 때만 설정, 1-10 O2)
  postgres: PostgresConfig | null;
  bcryptCost: number;
};

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return fallback;
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function parsePostgresConfig(
  source: Source,
  production: boolean,
  invalid: string[],
): PostgresConfig | null {
  const rawUrl = source.DATABASE_URL ?? "";
  if (!rawUrl.trim() && !hasControlChar(rawUrl)) return null;
  if (hasControlChar(rawUrl)) {
    invalid.push("DATABASE_URL");
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!/^postgres(ql)?:\/\//i.test(trimmed) || trimmed.length > 4096) {
    invalid.push("DATABASE_URL");
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    invalid.push("DATABASE_URL");
    return null;
  }
  let dbName: string;
  let user: string | undefined;
  let password: string | undefined;
  try {
    dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    user = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  } catch {
    invalid.push("DATABASE_URL");
    return null;
  }
  if (!parsed.hostname || !dbName) {
    invalid.push("DATABASE_URL");
    return null;
  }
  // IPv6 리터럴("[::1]")은 Node net.connect 호환을 위해 대괄호를 제거한다.
  const host = parsed.hostname.toLowerCase().replace(/^\[(.+)\]$/, "$1");
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const port = parsed.port ? Number(parsed.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    invalid.push("DATABASE_URL");
    return null;
  }

  // 쿼리 파라미터 검사: 위험 키 및 중복 sslmode(대소문자 무관)를 거부해 pg.Pool 옵션 덮어쓰기를 원천 차단한다.
  let sslModeParamCount = 0;
  let urlSsl = "";
  for (const [key, value] of parsed.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (lower === "sslmode") {
      sslModeParamCount += 1;
      urlSsl = value.trim().toLowerCase();
      continue;
    }
    if (FORBIDDEN_PG_QUERY_KEYS.has(lower)) {
      invalid.push("DATABASE_URL");
      return null;
    }
  }
  if (sslModeParamCount > 1) {
    invalid.push("DATABASE_URL");
    return null;
  }

  const rawSsl = source.DATABASE_SSL_MODE?.trim().toLowerCase() ?? "";
  let sslMode: DatabaseSslMode = production ? "verify-full" : isLoopback ? "disable" : "require";

  if (rawSsl) {
    if (!SSL_MODES.has(rawSsl as DatabaseSslMode)) {
      invalid.push("DATABASE_SSL_MODE");
    } else {
      sslMode = rawSsl as DatabaseSslMode;
    }
  } else if (urlSsl) {
    if (SSL_MODES.has(urlSsl as DatabaseSslMode)) {
      sslMode = urlSsl as DatabaseSslMode;
    } else {
      invalid.push("DATABASE_SSL_MODE");
    }
  }

  if (rawSsl && urlSsl && rawSsl !== urlSsl) {
    invalid.push("DATABASE_SSL_MODE");
  }
  if (production && !isLoopback && sslMode === "disable") {
    invalid.push("DATABASE_SSL_MODE");
  }
  if (production && !isLoopback && urlSsl && urlSsl !== "verify-full" && urlSsl !== "require") {
    if (!invalid.includes("DATABASE_SSL_MODE")) invalid.push("DATABASE_SSL_MODE");
  }

  let caCert: string | null = null;
  const rawCa = source.DATABASE_CA_CERT ?? "";
  if (rawCa.trim()) {
    const normalizedCa = rawCa.replace(/\\n/g, "\n").trim();
    if (
      normalizedCa.length > 65_536 ||
      !normalizedCa.includes("-----BEGIN CERTIFICATE-----") ||
      !normalizedCa.includes("-----END CERTIFICATE-----") ||
      sslMode !== "verify-full"
    ) {
      invalid.push("DATABASE_CA_CERT");
    } else {
      caCert = normalizedCa;
    }
  }

  const poolMax = parsePositiveInt(source.DATABASE_POOL_MAX, DEFAULT_POOL_MAX, 1, 50);
  if (poolMax === null) invalid.push("DATABASE_POOL_MAX");

  const statementTimeoutMs = parsePositiveInt(
    source.DATABASE_STATEMENT_TIMEOUT_MS,
    DEFAULT_STATEMENT_TIMEOUT_MS,
    1_000,
    120_000,
  );
  if (statementTimeoutMs === null) invalid.push("DATABASE_STATEMENT_TIMEOUT_MS");

  return {
    host,
    port,
    database: dbName,
    user,
    password,
    isLoopback,
    sslMode,
    caCert,
    poolMax: poolMax ?? DEFAULT_POOL_MAX,
    statementTimeoutMs: statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS,
  };
}

export function loadEnv(source: Source = process.env): Env {
  const production = isProduction(source);
  const missing: string[] = [];
  const invalid: string[] = [];

  // DB 위치: 운영에서는 기본값 없이 반드시 지정한다(실제 운영은 DATABASE_URL 권장, prod:preflight로 강제)
  const dataDir = source.PGLITE_DATA_DIR?.trim();
  const hasDatabaseUrl = Boolean(
    source.DATABASE_URL?.trim() || hasControlChar(source.DATABASE_URL ?? ""),
  );
  if (production && !dataDir && !hasDatabaseUrl) {
    missing.push("PGLITE_DATA_DIR 또는 DATABASE_URL");
  }
  const postgres = parsePostgresConfig(source, production, invalid);
  // 모든 요청의 헤더에 쓰이므로 잘못된 값은 시작할 때 막는다.
  try {
    attendanceLocationEnabled(source);
  } catch {
    invalid.push("ATTENDANCE_LOCATION_MODE");
  }

  let bcryptCost = PRODUCTION_BCRYPT_COST;
  if (!production && source.BCRYPT_COST) {
    const cost = Number(source.BCRYPT_COST);
    if (Number.isInteger(cost) && cost >= 4 && cost <= 15) bcryptCost = cost;
    else invalid.push("BCRYPT_COST");
  }

  if (missing.length > 0 || invalid.length > 0) {
    throw new EnvError([...missing, ...invalid.map((n) => `${n}(형식 오류)`)]);
  }
  return {
    production,
    pgliteDataDir: dataDir || DEV_DATA_DIR,
    postgres,
    bcryptCost,
  };
}
