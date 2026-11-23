// 환경변수는 이 파일에서만 읽는다(PRD 14.4-13). 비밀값과 환경마다 다른 설정은 코드에 넣지 않는다.
// 오류에는 변수 이름만 담고 값은 담지 않는다. 변수 목록과 설명은 .env.example에 있다.

export class EnvError extends Error {
  constructor(readonly names: string[]) {
    super(`환경변수 설정이 필요합니다: ${names.join(", ")} (.env.example 참고)`);
    this.name = "EnvError";
  }
}

type Source = Record<string, string | undefined>;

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
