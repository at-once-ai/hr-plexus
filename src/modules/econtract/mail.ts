import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  econtractKeys,
  emailDeliveryConfig,
  identityCheckMode,
  kakaoDeliveryMode,
  type RecordKeys,
} from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import {
  hashToken,
  myEmployeeId,
  newSessionToken,
  recordAudit,
  recordAudits,
} from "@/modules/auth";
import { type EmailSender, sendEmail, type TransactionalEmail } from "@/modules/email/sender";
import { contractLinkEmail, externalLinkPath } from "@/modules/email/templates";
import { type RecordCards, recordCards } from "@/modules/hris";
import { requireSubscribed } from "@/modules/subscription";
import { isWaiting } from "./client";
import { type Envelope, unseal } from "./crypto";
import { ContractDocuments, sha256 } from "./documents";
import { compareKakaoPhone, externalChannel, isKakaoPhoneHeld } from "./external-party";
import { contractKakaoMessage, type KakaoSender, sendKakao } from "./kakao";
import { type SignatureRecord, signatureAddress } from "./records";
import {
  contractBatchDeliveries,
  contractDeliveries,
  contractDrafts,
  contractSignatures,
  type DeliveryChannel,
} from "./schema";
import type { Party } from "./signature";
import { readSnapshot, type Snapshot } from "./snapshot";
import { ContractError, UUID } from "./terms";
import { companyTime, contractViews } from "./views";

type Run = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
// unreachable: 직원의 계정을 쓸 수 없고 따로 정한 메일도 없어 보낼 곳이 없다.
export type MailStatus = "mocked" | "sent" | "failed" | "unreachable";
type Target = {
  revision: number;
  kind: "turn" | "completed";
  party: Party;
  email: string;
  company: string;
  // 외부인 정보나 계약 이름을 읽는 암호화 본문
  sealed: Envelope | null;
  // 계정을 쓸 수 있는지
  active: boolean;
  // 회사 계정이 없는 외부인인지
  external: boolean;
};
type Planned =
  | {
      channel: "email";
      revision: number;
      kind: "turn" | "completed";
      party: Party;
      email: string;
      company: string;
      external: boolean;
      solo?: boolean;
      // 계정을 쓸 수 없고 따로 정한 메일도 없어 보낼 수 없는 내부 직원
      unreachable?: true;
    }
  | {
      channel: "kakao";
      revision: number;
      kind: "turn" | "completed";
      party: Party;
      phone: string;
      company: string;
      contractName: string;
      external: boolean;
      solo?: boolean;
    };
type Attempt = Planned & { attempt: string; link?: string };
// 외부인에게 보낼 때마다 링크를 새로 만든다. 앞 링크는 못 쓴다(X4). 값은 여기서만 알고 저장하지 않는다.
async function issueLink(tx: Tx, id: string) {
  const link = newSessionToken();
  const saved = await tx.execute(
    sql`select app_econtract_issue_link(${id}::uuid, ${hashToken(link)}) as ok`,
  );
  return (saved.rows[0] as { ok: boolean }).ok ? link : null;
}
async function tenantOf(tx: Tx) {
  const result = await tx.execute(sql`select app_tenant_id() as tenant`);
  return (result.rows[0] as { tenant: string }).tenant;
}
function unsealSnapshot(
  tenant: string,
  id: string,
  revision: number,
  sealed: Envelope,
  keys: () => RecordKeys,
) {
  return readSnapshot(unseal<Snapshot>(sealed, { tenant, document: id, revision }, keys()));
}
// 직원이 서명할 때 정한 메일(D3)과 카카오톡 번호(D6). 당사자는 받은 서명 함수로, HR은 표로 읽는다.
async function chosenRecord(
  tx: Tx,
  tenant: string,
  id: string,
  revision: number,
  keys: () => RecordKeys,
) {
  const received = await tx.execute(
    sql`select sealed from app_econtract_received_signatures(${id}::uuid) where party = 'employee'`,
  );
  const [stored] = received.rows.length
    ? (received.rows as { sealed: Envelope }[])
    : await tx
        .select({ sealed: contractSignatures.sealed })
        .from(contractSignatures)
        .where(
          and(
            eq(contractSignatures.documentId, id),
            eq(contractSignatures.revision, revision),
            eq(contractSignatures.party, "employee"),
          ),
        );
  if (!stored) throw new Error("직원의 서명을 찾을 수 없음");
  const address = signatureAddress(tenant, id, "employee", revision);
  return unseal<SignatureRecord>(stored.sealed, address, keys());
}
// 받는 쪽 메일이 거절하지 않을 크기(D2)
export const MAIL_FILE_MAX = 10 * 1024 * 1024;
const RESEND_SECONDS = 60;

// HR이 다시 보내도 되는 상태인지. 여러 번 누르거나 두 사람이 함께 눌러도 한 번만 보낸다.
async function requireResendable(tx: Tx, id: string) {
  await requireSubscribed(tx, "econtract");
  const summary =
    typeof id === "string" && UUID.test(id) ? await contractViews.summary(tx, id) : null;
  if (!summary)
    throw new ContractError("NOT_FOUND", "계약을 찾을 수 없거나 사용할 권한이 없습니다.");
  if (!(summary.status === "completed" || (isWaiting(summary.status) && summary.partiesOk)))
    throw new ContractError("CONFLICT", "지금은 안내를 보낼 사람이 없는 계약입니다.");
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
// 사람·안내 방법별로 실패하거나 결과가 확인되지 않은 것만 다시 보낸다.
async function onlyFailed(tx: Tx, id: string, planned: Planned[]) {
  if (!planned.length) return planned;
  const { revision, kind } = planned[0];
  const rows = await tx
    .select({
      party: contractDeliveries.party,
      channel: contractDeliveries.channel,
      status: contractDeliveries.status,
    })
    .from(contractDeliveries)
    .where(
      and(
        eq(contractDeliveries.documentId, id),
        eq(contractDeliveries.revision, revision),
        eq(contractDeliveries.kind, kind),
      ),
    )
    .orderBy(desc(contractDeliveries.attemptedAt));
  // 외부인의 링크가 잠겼으면 앞 안내가 잘 갔어도 새 링크를 보내야 한다.
  const locked = (await contractViews.link(tx, id))?.locked;
  const failed = planned.filter((item) => {
    if (item.external && locked) return true;
    const last = rows.find((r) => r.party === item.party && r.channel === item.channel);
    return !last || last.status === "failed" || last.status === "pending";
  });
  return failed.length ? failed : planned;
}
// 대상별 보낼 방법(메일·카카오톡)을 정한다(D6). 완료본 메일은 항상 보낸다.
async function expand(
  tx: Tx,
  id: string,
  found: Target[],
  keys: () => RecordKeys,
  cards: RecordCards,
) {
  const tenant = found.length ? await tenantOf(tx) : "";
  const soloCompleted =
    found.some((t) => t.kind === "completed") && !found.some((t) => t.party === "company");
  const planned: Planned[] = [];
  for (const target of found) {
    const { revision, kind, party, company, external } = target;
    if (external) {
      const snapshot = unsealSnapshot(tenant, id, revision, target.sealed as Envelope, keys);
      const ext = snapshot.external;
      if (!ext) throw new Error("외부인 정보를 찾을 수 없음");
      const mode = externalChannel(ext);
      if (kind === "completed" || mode !== "kakao")
        planned.push({
          channel: "email",
          revision,
          kind,
          party,
          email: ext.email,
          company,
          external: true,
        });
      if (mode === "kakao" || mode === "both")
        planned.push({
          channel: "kakao",
          revision,
          kind,
          party,
          phone: ext.phone,
          company,
          contractName: snapshot.template.name,
          external: true,
        });
      continue;
    }
    if (kind === "completed" && party === "employee") {
      // 서명 기록을 풀지 못하면 빈 주소로 두어 그 사람만 실패로 남긴다.
      const record = await chosenRecord(tx, tenant, id, revision, keys).catch(() => null);
      if (!record) {
        planned.push({
          channel: "email",
          revision,
          kind,
          party,
          email: "",
          company,
          external: false,
        });
        continue;
      }
      // 계정을 쓸 수 없으면 로그인 메일은 다른 사람이 넘겨받았을 수 있어 따로 정한 메일로만 보낸다.
      const email = target.active
        ? (record.deliverTo ?? target.email)
        : record.deliverTo && record.deliverTo !== target.email
          ? record.deliverTo
          : null;
      if (email === null)
        planned.push({
          channel: "email",
          revision,
          kind,
          party,
          email: "",
          company,
          external: false,
          unreachable: true,
        });
      else
        planned.push({
          channel: "email",
          revision,
          kind,
          party,
          email,
          company,
          external: false,
          solo: soloCompleted,
        });
      // 계정을 쓸 수 있는 직원이 서명할 때 번호를 적었으면 완료 안내를 카카오톡으로도 보낸다(D6).
      // 단, 인사기록카드(basic.phone)와 불일치하거나 대조 오류(fail-closed)이면 자동 발송을 보류한다(PRD 5.8 v1.30.85).
      if (target.active && record.kakaoPhone) {
        // HR 문맥에서는 계약 대상 직원 ID를 우선 읽고, 직원 본인 문맥(RLS상 drafts 미노출)에서만 myEmployeeId로 폴백한다.
        const [doc] = await tx
          .select({ employeeId: contractDrafts.employeeId })
          .from(contractDrafts)
          .where(eq(contractDrafts.id, id));
        const empId = doc?.employeeId ?? (await myEmployeeId(tx));
        const lookup = empId ? await cards.contactFor(tx, empId, ["phone"]) : null;
        const liveCheck =
          !lookup || lookup.status === "unavailable"
            ? "unregistered"
            : lookup.status === "error"
              ? "unverified"
              : compareKakaoPhone(record.kakaoPhone, lookup.phone);
        if (!isKakaoPhoneHeld(record.kakaoPhoneCheck, liveCheck)) {
          let contractName = "계약서";
          if (target.sealed) {
            try {
              contractName = unsealSnapshot(tenant, id, revision, target.sealed, keys).template
                .name;
            } catch {
              // 스냅샷 복호화가 실패해도 완료본 메일과 알림톡 발송 전체를 막지 않는다.
            }
          }
          planned.push({
            channel: "kakao",
            revision,
            kind,
            party,
            phone: record.kakaoPhone,
            company,
            contractName,
            external: false,
            solo: soloCompleted,
          });
        }
      }
      continue;
    }
    planned.push({
      channel: "email",
      revision,
      kind,
      party,
      email: target.email,
      company,
      external: false,
    });
  }
  return planned;
}
// 보내기 전에 시도를 남긴다. 도중에 끊겨도 "결과 확인 안 됨"으로 보인다.
async function reserve(
  tx: Tx,
  id: string,
  resend: boolean,
  keys: () => RecordKeys,
  cards: RecordCards,
): Promise<{ attempts: Attempt[]; unreachable: boolean }> {
  await lockTimeline(tx);
  if (resend) await requireResendable(tx, id);
  const result = await tx.execute(
    sql`select revision, kind, party, email, company, sealed, active, external from app_econtract_mail_targets(${id}::uuid) order by party`,
  );
  const planned = await expand(tx, id, result.rows as Target[], keys, cards);
  const selected = resend ? await onlyFailed(tx, id, planned) : planned;
  const attempts: Attempt[] = [];
  let unreachable = false;
  for (const item of selected) {
    if (item.channel === "email" && item.unreachable) {
      unreachable = true;
      continue;
    }
    const attempt = randomUUID();
    const { revision, kind, party, channel } = item;
    const saved = await tx.execute(
      sql`select app_econtract_start_delivery(${attempt}::uuid, ${id}::uuid, ${revision}::integer, ${kind}, ${party}, ${channel}) as ok`,
    );
    if ((saved.rows[0] as { ok: boolean }).ok) attempts.push({ ...item, attempt });
  }
  // 같은 발송에서 메일과 카카오톡을 둘 다 보내면 같은 새 링크를 담아 앞 링크가 바로 무효가 되지 않게 한다.
  if (attempts.some((a) => a.external)) {
    const link = await issueLink(tx, id);
    if (!link) throw new Error("외부인 링크를 만들 수 없음");
    for (const item of attempts) if (item.external) item.link = link;
  }
  return { attempts, unreachable };
}

// 받는 사람을 표시한 사본을 만들고, 보내기 전에 해시를 남긴다.
async function attach(
  run: Run,
  documents: ContractDocuments,
  attempt: string,
  email: string,
  file: { number: string; pdf: Uint8Array; at: string },
) {
  const copy = await documents.copy(file.pdf, { email, at: file.at, mailed: true });
  const fits = copy.length <= MAIL_FILE_MAX;
  const saved = await run((tx) =>
    tx.execute(
      sql`select app_econtract_attach_delivery(${attempt}::uuid, ${fits ? sha256(copy) : null}) as ok`,
    ),
  );
  if (!(saved.rows[0] as { ok: boolean }).ok) throw new Error("첨부 기록을 남길 수 없음");
  return fits ? { name: `${file.number}.pdf`, content: copy } : ("too_large" as const);
}

// 지금 차례인 사람에게는 링크를, 완료되면 서명본 PDF 메일과(선택 시) 카카오톡 알림톡을 보낸다(U6·D1·D5~D8).
// 업무를 커밋한 뒤에 부른다. 발송이 실패해도 서명은 그대로이며 HR이 다시 보낸다.
export async function notifyContract(
  run: Run,
  id: string,
  {
    resend = false,
    sender = sendEmail,
    kakaoSender = sendKakao,
    keys = econtractKeys,
    cards = recordCards,
  }: {
    resend?: boolean;
    sender?: EmailSender;
    kakaoSender?: KakaoSender;
    keys?: () => RecordKeys;
    cards?: RecordCards;
  } = {},
): Promise<MailStatus | null> {
  try {
    const { attempts, unreachable } = await run((tx) => reserve(tx, id, resend, keys, cards));
    const documents = new ContractDocuments(keys);
    // 완료 메일이 있을 때만 서명본을 읽는다. 읽지 못하면 링크만 보내지 않고 실패로 남긴다.
    const signed = attempts.some((a) => a.kind === "completed" && a.channel === "email")
      ? await run(async (tx) => ({
          ...(await documents.original(tx, id)),
          at: await companyTime(tx),
        })).catch(() => null)
      : null;
    const results: MailStatus[] = [];
    for (const target of attempts) {
      const { attempt, revision, kind, party, company, link } = target;
      let status: MailStatus = "failed";
      let fallbackSms = false;
      let file: Awaited<ReturnType<typeof attach>> | undefined;
      try {
        if (target.channel === "email") {
          if (!target.email) throw new Error("받을 메일을 읽을 수 없음");
          if (kind === "completed") {
            if (!signed) throw new Error("서명본을 읽을 수 없음");
            file = await attach(run, documents, attempt, target.email, signed);
          }
          status = await sender(
            contractLinkEmail(target.email, { id, kind, company, link, file, solo: target.solo }),
          );
        } else {
          if (!target.phone) throw new Error("받을 휴대폰 번호를 읽을 수 없음");
          const sent = await kakaoSender(
            contractKakaoMessage(target.phone, {
              id,
              kind,
              company,
              contractName: target.contractName,
              link,
              solo: target.solo,
            }),
          );
          status = sent.status;
          fallbackSms = status !== "failed" && sent.fallbackSms;
        }
      } catch {
        // 주소·번호나 공급자 응답을 로그에 남기지 않는다. 실패로 기록해 HR 화면에 표시한다.
      }
      results.push(status);
      const channel: DeliveryChannel = target.channel;
      await run(async (tx) => {
        await tx.execute(
          sql`select app_econtract_finish_delivery(${attempt}::uuid, ${status}, ${fallbackSms})`,
        );
        await recordAudit(tx, {
          action: "econtract.notify",
          targetType: "econtract",
          targetId: id,
          detail: {
            revision,
            kind,
            party,
            channel,
            status,
            ...(file && { attached: file !== "too_large" }),
            ...(fallbackSms && { fallbackSms: true }),
          },
        });
      });
    }
    if (results.includes("failed")) return "failed";
    return unreachable ? "unreachable" : (results[0] ?? null);
  } catch (error) {
    if (resend && error instanceof ContractError) throw error;
    console.error("전자계약 안내 처리에 실패했습니다.");
    return "failed";
  }
}

// 시험 환경에서만 HR 화면에 링크를 보여 준다(W2). 운영이나 실제 발송 설정에서는 만들지 않는다.
export function testLinkAvailable() {
  try {
    return (
      identityCheckMode() === "mock" &&
      emailDeliveryConfig().mode === "mock" &&
      kakaoDeliveryMode() === "mock"
    );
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
        const started: {
          attempt: string;
          documentId: string;
          revision: number;
          kind: "turn" | "completed";
          party: Party;
          email: string;
          company: string;
        }[] = [];
        for (const target of due.rows as {
          documentId: string;
          revision: number;
          kind: "turn" | "completed";
          party: Party;
          email: string;
          company: string;
        }[]) {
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
              detail: {
                revision: r.revision,
                kind: "turn",
                party: "employee",
                channel: "email",
                status: r.status,
              },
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
