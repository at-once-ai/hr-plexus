import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  econtractKeys,
  emailDeliveryConfig,
  identityCheckMode,
  type RecordKeys,
} from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { hashToken, newSessionToken, recordAudit, recordAudits } from "@/modules/auth";
import { type EmailSender, sendEmail, type TransactionalEmail } from "@/modules/email/sender";
import { contractLinkEmail, externalLinkPath } from "@/modules/email/templates";
import { requireSubscribed } from "@/modules/subscription";
import { isWaiting } from "./client";
import { type Envelope, unseal } from "./crypto";
import { contractBatchDeliveries, contractDeliveries } from "./schema";
import type { Party } from "./signature";
import type { Snapshot } from "./snapshot";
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
  // 외부인의 이메일이 든 계약 내용
  sealed: Envelope | null;
};
type Attempt = Target & { attempt: string; link?: string };
// 외부인에게 보낼 때마다 링크를 새로 만든다. 앞 링크는 못 쓴다(X4). 값은 여기서만 알고 저장하지 않는다.
async function issueLink(tx: Tx, id: string) {
  const link = newSessionToken();
  const saved = await tx.execute(
    sql`select app_econtract_issue_link(${id}::uuid, ${hashToken(link)}) as ok`,
  );
  return (saved.rows[0] as { ok: boolean }).ok ? link : null;
}
async function externalEmail(
  tx: Tx,
  id: string,
  { sealed, revision }: Target,
  keys: () => RecordKeys,
) {
  const result = await tx.execute(sql`select app_tenant_id() as tenant`);
  const { tenant } = result.rows[0] as { tenant: string };
  const address = { tenant, document: id, revision };
  return unseal<Snapshot>(sealed as Envelope, address, keys()).external?.email ?? "";
}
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
  // 외부인의 링크가 잠겼으면 앞 메일이 잘 갔어도 새 링크를 보내야 한다.
  const locked = (await contractViews.link(tx, id))?.locked;
  const failed = targets.filter((t) => {
    if (t.sealed && locked) return true;
    const last = rows.find((r) => r.party === t.party);
    return !last || last.status === "failed" || last.status === "pending";
  });
  return failed.length ? failed : targets;
}
// 보내기 전에 시도를 남긴다. 도중에 끊겨도 "결과 확인 안 됨"으로 보인다.
async function reserve(
  tx: Tx,
  id: string,
  resend: boolean,
  keys: () => RecordKeys,
): Promise<Attempt[]> {
  await lockTimeline(tx);
  if (resend) await requireResendable(tx, id);
  const result = await tx.execute(
    sql`select revision, kind, party, email, company, sealed from app_econtract_mail_targets(${id}::uuid) order by party`,
  );
  const found = result.rows as Target[];
  const attempts: Attempt[] = [];
  for (const target of resend ? await onlyFailed(tx, id, found) : found) {
    const attempt = randomUUID();
    const { revision, kind, party } = target;
    const saved = await tx.execute(
      sql`select app_econtract_start_delivery(${attempt}::uuid, ${id}::uuid, ${revision}::integer, ${kind}, ${party}) as ok`,
    );
    if (!(saved.rows[0] as { ok: boolean }).ok) continue;
    if (!target.sealed) attempts.push({ ...target, attempt });
    else {
      const link = await issueLink(tx, id);
      const email = await externalEmail(tx, id, target, keys);
      if (!link || !email) throw new Error("외부인 링크를 만들 수 없음");
      attempts.push({ ...target, attempt, email, link });
    }
  }
  return attempts;
}

// 지금 차례인 사람이나 완료된 두 사람에게 링크만 보낸다(U6).
// 업무를 커밋한 뒤에 부른다. 메일이 실패해도 서명은 그대로이며 HR이 다시 보낸다.
export async function notifyContract(
  run: Run,
  id: string,
  {
    resend = false,
    sender = sendEmail,
    keys = econtractKeys,
  }: { resend?: boolean; sender?: EmailSender; keys?: () => RecordKeys } = {},
): Promise<MailStatus | null> {
  try {
    const attempts = await run((tx) => reserve(tx, id, resend, keys));
    const results: MailStatus[] = [];
    for (const { attempt, email, revision, kind, party, company, link } of attempts) {
      let status: MailStatus = "failed";
      try {
        status = await sender(contractLinkEmail(email, { id, kind, company, link }));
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

// 시험 환경에서만 HR 화면에 링크를 보여 준다(W2). 운영이나 실제 메일 설정에서는 만들지 않는다.
export function testLinkAvailable() {
  try {
    return identityCheckMode() === "mock" && emailDeliveryConfig().mode === "mock";
  } catch {
    return false;
  }
}
export async function testLink(tx: Tx, id: string) {
  await lockTimeline(tx);
  await requireSubscribed(tx, "econtract");
  if (!testLinkAvailable())
    throw new ContractError("CONFLICT", "시험용 링크는 시험 환경에서만 만들 수 있습니다.");
  // 관리하는 HR만 만든다. 회사 서명자나 상대방에게는 주지 않는다.
  const summary =
    typeof id === "string" && UUID.test(id) ? await contractViews.summary(tx, id) : null;
  const link = summary && (await issueLink(tx, id));
  if (!link) throw new ContractError("CONFLICT", "지금은 상대방이 열 수 있는 상태가 아닙니다.");
  await recordAudit(tx, {
    action: "econtract.external.testlink",
    targetType: "econtract",
    targetId: id,
    detail: { revision: summary.revision },
  });
  return { path: externalLinkPath(link) };
}

type Options = { resend?: boolean; sender?: EmailSender };
async function deliver(sender: EmailSender, message: () => TransactionalEmail) {
  try {
    return await sender(message());
  } catch {
    // 주소나 공급자 응답을 로그에 남기지 않는다. 실패로 기록해 HR 화면에 표시한다.
    return "failed" as const;
  }
}
// 묶음을 요청하면 회사 서명자에게 한 통만 보낸다(B10).
export async function notifyBatchSigner(
  run: Run,
  id: string,
  { resend = false, sender = sendEmail }: Options = {},
): Promise<MailStatus | null> {
  try {
    const attempt = randomUUID();
    const target = await run(async (tx) => {
      await lockTimeline(tx);
      await requireSubscribed(tx, "econtract");
      if (typeof id !== "string" || !UUID.test(id)) return null;
      const found = await tx.execute(
        sql`select email, company from app_econtract_batch_mail_target(${id}::uuid)`,
      );
      const row = found.rows[0] as { email: string; company: string } | undefined;
      if (!row) return null;
      const [last] = await tx
        .select({
          recent: sql<boolean>`${contractBatchDeliveries.attemptedAt} > now() - make_interval(secs => ${RESEND_SECONDS})`,
        })
        .from(contractBatchDeliveries)
        .where(eq(contractBatchDeliveries.batchId, id))
        .orderBy(desc(contractBatchDeliveries.attemptedAt))
        .limit(1);
      if (last?.recent)
        throw new ContractError("CONFLICT", "방금 보내려고 시도했습니다. 1분 뒤에 다시 보내세요.");
      const saved = await tx.execute(
        sql`select app_econtract_start_batch_delivery(${attempt}::uuid, ${id}::uuid) as ok`,
      );
      return (saved.rows[0] as { ok: boolean }).ok ? row : null;
    });
    if (!target) return null;
    const status = await deliver(sender, () =>
      contractLinkEmail(target.email, { id, kind: "turn", company: target.company, batch: true }),
    );
    await run(async (tx) => {
      await tx.execute(
        sql`select app_econtract_finish_batch_delivery(${attempt}::uuid, ${status})`,
      );
      await recordAudit(tx, {
        action: "econtract.batch.notify",
        targetType: "econtract_batch",
        targetId: id,
        detail: { status },
      });
    });
    return status;
  } catch (error) {
    if (resend && error instanceof ContractError) throw error;
    console.error("전자계약 묶음 메일 처리에 실패했습니다.");
    return "failed";
  }
}

const MAIL_CHUNK = 20;
// 회사가 서명한 묶음의 직원에게 한 명씩 보낸다. 받지 못한 사람만 고르므로 다시 불러도 두 번 가지 않는다(X17).
export async function notifyBatchEmployees(
  run: Run,
  id: string,
  { sender = sendEmail }: Pick<Options, "sender"> = {},
): Promise<{ sent: number; failed: number }> {
  const done = { sent: 0, failed: 0 };
  if (typeof id !== "string" || !UUID.test(id)) return done;
  const tried: string[] = [];
  try {
    for (;;) {
      const attempts = await run(async (tx) => {
        await lockTimeline(tx);
        await requireSubscribed(tx, "econtract");
        const due = await tx.execute(
          sql`select document_id as "documentId", revision, kind, party, email, company
            from app_econtract_batch_mail_due(${id}::uuid,
              array(select jsonb_array_elements_text(${JSON.stringify(tried)}::jsonb)::uuid), ${MAIL_CHUNK})`,
        );
        const started: (Attempt & { documentId: string })[] = [];
        for (const target of due.rows as (Target & { documentId: string })[]) {
          tried.push(target.documentId);
          const attempt = randomUUID();
          const saved = await tx.execute(
            sql`select app_econtract_start_delivery(${attempt}::uuid, ${target.documentId}::uuid,
              ${target.revision}::integer, ${target.kind}, ${target.party}) as ok`,
          );
          if ((saved.rows[0] as { ok: boolean }).ok) started.push({ ...target, attempt });
        }
        return { started, more: due.rows.length === MAIL_CHUNK };
      });
      const results: { attempt: string; id: string; revision: number; status: MailStatus }[] = [];
      for (const { attempt, documentId, revision, kind, email, company } of attempts.started) {
        const status = await deliver(sender, () =>
          contractLinkEmail(email, { id: documentId, kind, company }),
        );
        done[status === "failed" ? "failed" : "sent"]++;
        results.push({ attempt, id: documentId, revision, status });
      }
      if (results.length)
        await run(async (tx) => {
          for (const r of results)
            await tx.execute(
              sql`select app_econtract_finish_delivery(${r.attempt}::uuid, ${r.status})`,
            );
          await recordAudits(
            tx,
            results.map((r) => ({
              action: "econtract.notify",
              targetType: "econtract",
              targetId: r.id,
              detail: { revision: r.revision, kind: "turn", party: "employee", status: r.status },
            })),
          );
        });
      if (!attempts.more) return done;
    }
  } catch {
    // 업무는 이미 저장됐다. 보내지 못한 사람은 HR 화면에 남아 다시 보낼 수 있다.
    console.error("전자계약 묶음 메일 처리에 실패했습니다.");
    return { ...done, failed: done.failed + 1 };
  }
}
