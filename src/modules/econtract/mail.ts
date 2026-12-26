import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudit } from "@/modules/auth";
import { type EmailSender, sendEmail } from "@/modules/email/sender";
import { contractLinkEmail } from "@/modules/email/templates";
import { requireSubscribed } from "@/modules/subscription";
import { isWaiting } from "./client";
import { contractDeliveries } from "./schema";
import type { Party } from "./signature";
import { ContractError, UUID } from "./terms";
import { contractViews } from "./views";

type Run = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
export type MailStatus = "mocked" | "sent" | "failed";
type Target = {
  revision: number;
  kind: "turn" | "completed";
  party: Party;
  email: string;
  company: string;
};
type Attempt = Target & { attempt: string };
const RESEND_SECONDS = 60;

// HR이 다시 보내도 되는 상태인지. 여러 번 누르거나 두 사람이 함께 눌러도 한 번만 보낸다.
async function requireResendable(tx: Tx, id: string) {
  await requireSubscribed(tx, "econtract");
  const summary =
    typeof id === "string" && UUID.test(id) ? await contractViews.summary(tx, id) : null;
  if (!summary)
    throw new ContractError("NOT_FOUND", "계약을 찾을 수 없거나 사용할 권한이 없습니다.");
  if (!(summary.status === "completed" || (isWaiting(summary.status) && summary.partiesOk)))
    throw new ContractError("CONFLICT", "지금은 메일을 보낼 사람이 없는 계약입니다.");
  const [last] = await tx
    .select({
      recent: sql<boolean>`${contractDeliveries.attemptedAt} > now() - make_interval(secs => ${RESEND_SECONDS})`,
    })
    .from(contractDeliveries)
    .where(eq(contractDeliveries.documentId, id))
    .orderBy(desc(contractDeliveries.attemptedAt))
    .limit(1);
  if (last?.recent)
    throw new ContractError("CONFLICT", "방금 보내려고 시도했습니다. 1분 뒤에 다시 보내세요.");
}
// 같은 안내가 한 사람에게만 실패했으면 그 사람에게만 다시 보낸다.
async function onlyFailed(tx: Tx, id: string, targets: Target[]) {
  if (!targets.length) return targets;
  const { revision, kind } = targets[0];
  const rows = await tx
    .select({ party: contractDeliveries.party, status: contractDeliveries.status })
    .from(contractDeliveries)
    .where(
      and(
        eq(contractDeliveries.documentId, id),
        eq(contractDeliveries.revision, revision),
        eq(contractDeliveries.kind, kind),
      ),
    )
    .orderBy(desc(contractDeliveries.attemptedAt));
  const failed = targets.filter((t) => {
    const last = rows.find((r) => r.party === t.party);
    return !last || last.status === "failed" || last.status === "pending";
  });
  return failed.length ? failed : targets;
}
// 보내기 전에 시도를 남긴다. 도중에 끊겨도 "결과 확인 안 됨"으로 보인다.
async function reserve(tx: Tx, id: string, resend: boolean): Promise<Attempt[]> {
  await lockTimeline(tx);
  if (resend) await requireResendable(tx, id);
  const result = await tx.execute(
    sql`select revision, kind, party, email, company from app_econtract_mail_targets(${id}::uuid) order by party`,
  );
  const found = result.rows as Target[];
  const attempts: Attempt[] = [];
  for (const target of resend ? await onlyFailed(tx, id, found) : found) {
    const attempt = randomUUID();
    const { revision, kind, party } = target;
    const saved = await tx.execute(
      sql`select app_econtract_start_delivery(${attempt}::uuid, ${id}::uuid, ${revision}::integer, ${kind}, ${party}) as ok`,
    );
    if ((saved.rows[0] as { ok: boolean }).ok) attempts.push({ ...target, attempt });
  }
  return attempts;
}

// 지금 차례인 사람이나 완료된 두 사람에게 링크만 보낸다(U6).
// 업무를 커밋한 뒤에 부른다. 메일이 실패해도 서명은 그대로이며 HR이 다시 보낸다.
export async function notifyContract(
  run: Run,
  id: string,
  { resend = false, sender = sendEmail }: { resend?: boolean; sender?: EmailSender } = {},
): Promise<MailStatus | null> {
  try {
    const attempts = await run((tx) => reserve(tx, id, resend));
    const results: MailStatus[] = [];
    for (const { attempt, email, revision, kind, party, company } of attempts) {
      let status: MailStatus = "failed";
      try {
        status = await sender(contractLinkEmail(email, { id, kind, company }));
      } catch {
        // 주소나 공급자 응답을 로그에 남기지 않는다. 실패로 기록해 HR 화면에 표시한다.
      }
      results.push(status);
      await run(async (tx) => {
        await tx.execute(sql`select app_econtract_finish_delivery(${attempt}::uuid, ${status})`);
        await recordAudit(tx, {
          action: "econtract.notify",
          targetType: "econtract",
          targetId: id,
          detail: { revision, kind, party, status },
        });
      });
    }
    if (!results.length) return null;
    return results.includes("failed") ? "failed" : results[0];
  } catch (error) {
    if (resend && error instanceof ContractError) throw error;
    console.error("전자계약 메일 처리에 실패했습니다.");
    return "failed";
  }
}
