import { eq } from "drizzle-orm";
import { codes } from "./schema";
import { BEGINNING, type Tx } from "./tenant";

export type CodeKind = (typeof codes.$inferSelect)["kind"];

// 코드표는 승인 절차 없이 HR 담당자가 관리한다(PRD 14.4-4의 승인 대상이 아님).
export async function createCode(
  tx: Tx,
  input: {
    kind: CodeKind;
    code: string;
    name: string;
    isLeader?: boolean;
    validFrom?: string;
    validTo?: string;
  },
) {
  const [row] = await tx
    .insert(codes)
    .values({ ...input, validFrom: input.validFrom ?? BEGINNING })
    .returning({ id: codes.id });
  return row.id;
}

// 코드 사용을 끝낸다. 과거 이력은 그대로 이 코드로 조회된다(PRD 14.4-7).
export async function closeCode(tx: Tx, codeId: string, lastDay: string) {
  await tx.update(codes).set({ validTo: lastDay }).where(eq(codes.id, codeId));
}

export async function listCodes(tx: Tx) {
  return tx.select().from(codes);
}
