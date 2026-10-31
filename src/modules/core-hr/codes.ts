import { eq } from "drizzle-orm";
import { LIMITS } from "@/lib/input";
import { requirePermission } from "@/modules/auth";
import { checkLengths } from "./errors";
import { autoCodeOf } from "./org-codes";
import { codes } from "./schema";
import { BEGINNING, type Tx } from "./tenant";

export type CodeKind = (typeof codes.$inferSelect)["kind"];

// 코드표는 승인 절차 없이 전사 범위 HR 담당자가 관리한다(PRD 14.4-4의 승인 대상이 아님, 14.4-10).
export async function createCode(
  tx: Tx,
  input: {
    kind: CodeKind;
    // 비우면 종류별 접두어 + 순번으로 자동 부여(PRD 14.4-7 v1.17)
    code?: string;
    name: string;
    isLeader?: boolean;
    validFrom?: string;
    validTo?: string;
  },
) {
  await requirePermission(tx, "hr.all", { action: "code.create" });
  checkLengths([
    ["코드", input.code, LIMITS.code],
    ["코드 이름", input.name, LIMITS.name],
  ]);
  const code =
    input.code ||
    autoCodeOf(
      input.kind,
      (await listCodes(tx)).filter((c) => c.kind === input.kind).map((c) => c.code),
      1,
    )[0];
  const [row] = await tx
    .insert(codes)
    .values({ ...input, code, validFrom: input.validFrom ?? BEGINNING })
    .returning({ id: codes.id });
  return row.id;
}

// 코드 사용을 끝낸다. 과거 이력은 그대로 이 코드로 조회된다(PRD 14.4-7).
export async function closeCode(tx: Tx, codeId: string, lastDay: string) {
  await requirePermission(tx, "hr.all", { action: "code.close" });
  await tx.update(codes).set({ validTo: lastDay }).where(eq(codes.id, codeId));
}

export async function listCodes(tx: Tx) {
  return tx.select().from(codes);
}
