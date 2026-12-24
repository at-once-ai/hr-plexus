import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { HelpdeskError } from "./fields";

export async function requireStandaloneRegulation(tx: Tx, documentId: string) {
  const result = await tx.execute(
    sql`select app_policy_document_owned(${documentId}::uuid) as owned`,
  );
  if ((result.rows[0] as { owned: boolean }).owned)
    throw new HelpdeskError("STATE", "묶음에서 관리하는 규정입니다. 규정 묶음에서 처리하세요.");
}
