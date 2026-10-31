import { CoreHrError } from "./errors";
import { organizations } from "./schema";
import type { Tx } from "./tenant";

// 조직 코드(PRD 14.4-6 v1.15). 사람이 보는 코드이고 시스템 안의 연결은 조직 ID로 한다.
// 기본은 자동 부여(ORG0001부터, 지금까지 쓴 가장 큰 번호 다음). 따로 쓰는 관리 코드가 있으면 직접 적는다.

export const ROOT_ORG_CODE = "ORG0000";
export const ORG_CODE_PATTERN = /^[A-Za-z0-9-]{1,50}$/;
const AUTO = /^ORG(\d+)$/;

export const orgCodeProblem = (code: string) =>
  ORG_CODE_PATTERN.test(code) ? null : "조직 코드는 영문·숫자·하이픈 50자까지 적을 수 있습니다.";

// 자동 번호: 이미 쓴 코드와 이번에 직접 적은 코드 중 ORG+숫자 형식의 가장 큰 번호 다음부터
export function autoCodes(used: Iterable<string>, count: number) {
  let max = 0;
  for (const code of used) {
    const m = AUTO.exec(code);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return Array.from({ length: count }, (_, i) => `ORG${String(max + i + 1).padStart(4, "0")}`);
}

export async function existingOrgCodes(tx: Tx) {
  const rows = await tx.select({ code: organizations.code }).from(organizations);
  return new Set(rows.map((r) => r.code));
}

// 새 조직들의 코드를 정한다: 적은 코드는 형식·중복을 확인하고, 비운 것은 자동으로 붙인다
export async function assignOrgCodes(tx: Tx, wanted: (string | null | undefined)[]) {
  const used = await existingOrgCodes(tx);
  const given = new Set<string>();
  for (const code of wanted) {
    if (!code) continue;
    const problem = orgCodeProblem(code);
    if (problem) throw new CoreHrError("INVALID_ORG_CODE", problem);
    if (used.has(code) || given.has(code)) {
      throw new CoreHrError("ORG_CODE_TAKEN", `이미 사용 중인 조직 코드입니다("${code}").`);
    }
    given.add(code);
  }
  const auto = autoCodes([...used, ...given], wanted.filter((c) => !c).length);
  return wanted.map((code) => code || (auto.shift() as string));
}
