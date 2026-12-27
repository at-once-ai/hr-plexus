import { desc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { requireSubscribed } from "@/modules/subscription";
import type { ContractStatus } from "./client";
import { contractBatchDeliveries, contractBatches } from "./schema";
import { ContractError, UUID } from "./terms";

export type BatchRow = {
  id: string;
  employeeName: string;
  empNo: string;
  signerName: string | null;
  status: ContractStatus;
  revision: number;
  partiesOk: boolean;
  // 직원 차례 안내 메일의 마지막 결과
  mail: "pending" | "mocked" | "sent" | "failed" | null;
};
const RECENT = 10;

const localDay = sql<string>`to_char(${contractBatches.createdAt} at time zone
  (select timezone from tenants where id = app_tenant_id()), 'YYYY-MM-DD')`;

// HR이 보는 묶음. RLS와 DB 함수가 권한 범위 안의 계약만 보여 준다.
export const contractBatchViews = {
  async recent(tx: Tx) {
    await requireSubscribed(tx, "econtract");
    return tx
      .select({
        id: contractBatches.id,
        template: contractBatches.template,
        size: contractBatches.size,
        createdOn: localDay,
        dueOn: contractBatches.dueOn,
      })
      .from(contractBatches)
      .orderBy(desc(contractBatches.createdAt), contractBatches.id)
      .limit(RECENT);
  },
  async get(tx: Tx, id: string) {
    await requireSubscribed(tx, "econtract");
    const [batch] =
      typeof id === "string" && UUID.test(id)
        ? await tx
            .select({
              id: contractBatches.id,
              template: contractBatches.template,
              size: contractBatches.size,
              createdOn: localDay,
              dueOn: contractBatches.dueOn,
            })
            .from(contractBatches)
            .where(eq(contractBatches.id, id))
        : [];
    if (!batch)
      throw new ContractError("NOT_FOUND", "묶음을 찾을 수 없거나 사용할 권한이 없습니다.");
    const found = await tx.execute(
      sql`select id, employee_name as "employeeName", emp_no as "empNo", signer_name as "signerName", status, revision,
        parties_ok as "partiesOk", mail from app_econtract_batch_rows(${batch.id}::uuid)`,
    );
    const [companyMail] = await tx
      .select({
        status: contractBatchDeliveries.status,
        at: contractBatchDeliveries.attemptedAt,
      })
      .from(contractBatchDeliveries)
      .where(eq(contractBatchDeliveries.batchId, batch.id))
      .orderBy(desc(contractBatchDeliveries.attemptedAt))
      .limit(1);
    return { ...batch, rows: found.rows as BatchRow[], companyMail: companyMail ?? null };
  },
};
