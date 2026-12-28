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

// 개발 PC 기본값: 로컬 개발 DB(PGlite) 위치
const DEV_DATA_DIR = "./.data/pglite";
// 운영 비밀번호 해시 비용(PRD 14.4-13). 테스트만 BCRYPT_COST로 낮출 수 있다
const PRODUCTION_BCRYPT_COST = 12;

export function isProduction(source: Source = process.env) {
  return source.NODE_ENV === "production";
}

export type Env = {
  production: boolean;
  // 로컬 PGlite 데이터 위치
  pgliteDataDir: string;
  bcryptCost: number;
};

export function loadEnv(source: Source = process.env): Env {
  const production = isProduction(source);
  const missing: string[] = [];
  const invalid: string[] = [];

  // DB 위치: 운영에서는 기본값 없이 반드시 지정한다
  const dataDir = source.PGLITE_DATA_DIR?.trim();
  if (production && !dataDir && !source.DATABASE_URL)
    missing.push("PGLITE_DATA_DIR 또는 DATABASE_URL");
  // 운영 PostgreSQL 연결은 클라우드 선정 때 붙인다(PRD 13장 미결 5)
  if (source.DATABASE_URL) {
    if (!/^postgres(ql)?:\/\//.test(source.DATABASE_URL)) invalid.push("DATABASE_URL");
    else throw new EnvError(["DATABASE_URL (PostgreSQL 연결은 아직 지원하지 않습니다)"]);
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
  return { production, pgliteDataDir: dataDir || DEV_DATA_DIR, bcryptCost };
}
