// 2-3d-1 지원자 안내 메일과 결과 통보(PRD 5.2 v1.30.122, T1~T3).
// 단계를 옮겨도 저절로 나가지 않는다. 그 공고를 맡은 HR이 받는 사람과 글을 확인하고 보낸다. DB(0072)가 같은 규칙을 다시 막는다.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { emailDeliveryConfig } from "@/config/env";
import type { Tx } from "@/db/client";
import { AccessDeniedError, recordAudit } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { type EmailSender, sendEmail } from "@/modules/email/sender";
import { applicantNoticeEmail } from "@/modules/email/templates";
import { keysOrRefuse, open, reviewPosting } from "./applicants";
import type { Answers } from "./applications";
import { sealJson } from "./crypto";
import {
  fillNotice,
  isDecided,
  isNoticeKind,
  isResultNotice,
  NOTICE,
  NOTICE_DEFAULTS,
  NOTICE_KINDS,
  type NoticeKind,
  type NoticeStatus,
  stageName,
} from "./labels";
import { atsApplications, atsNotices, atsNoticeTemplates } from "./schema";
import { AtsError, clean, invalid, requireRead, UUID_RE } from "./service";
import { readStages } from "./stages";

type Run = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
type Keys = ReturnType<typeof keysOrRefuse>;
type Written = { subject: string; body: string };

// 다시 보내면 같은 기록을 쓰므로 횟수와 상태까지 봐야 그사이 바뀐 것을 안다.
const mark = (n?: { id: string; attempts: number; status: NoticeStatus }) =>
  n ? `${n.id}.${n.attempts}.${n.status}` : "";
const STUCK = sql`now() - interval '10 minutes'`;
const changed = () =>
  new AtsError(
    "CONFLICT",
    "그사이 단계가 바뀌었거나 이미 안내한 지원자가 있습니다. 아무에게도 보내지 않았습니다. 새로 고쳐 확인해 주세요.",
  );
const sqlCode = (error: unknown) => {
  const e = error as { code?: string; cause?: { code?: string } };
  return e.cause?.code ?? e.code;
};

function checkKind(kind: string): NoticeKind {
  if (!isNoticeKind(kind)) throw invalid("안내 종류를 선택해 주세요.");
  return kind;
}

function checkText(input: Written): Written {
  const subject = clean(input.subject, "제목", NOTICE.subject);
  const body = clean(input.body, "내용", NOTICE.body, true);
  if (!subject) throw invalid("제목을 입력해 주세요.");
  if (!body) throw invalid("내용을 입력해 주세요.");
  // 잘못 적은 바꿔 넣는 말이 지원자에게 그대로 나가지 않게 한다.
  const unknown = `${subject}\n${body}`
    .match(/\{[^{}\n]{0,20}\}/g)
    ?.find((x) => !["{이름}", "{공고}", "{회사}"].includes(x));
  if (unknown) {
    throw invalid(`${unknown}은(는) 쓸 수 없습니다. {이름}, {공고}, {회사}만 바꿔 넣습니다.`);
  }
  return { subject, body };
}

// ---- 회사 공통 글 ----

export async function noticeTemplates(tx: Tx) {
  await requireRead(tx);
  const rows = await tx.select().from(atsNoticeTemplates);
  return (Object.keys(NOTICE_KINDS) as NoticeKind[]).map((kind) => {
    const row = rows.find((x) => x.kind === kind);
    const { subject, body } = row ?? NOTICE_DEFAULTS[kind];
    return { kind, subject, body, version: row?.version ?? 0 };
  });
}

export async function saveNoticeTemplate(
  tx: Tx,
  given: string,
  input: Written & { version: number },
) {
  await requireRead(tx);
  const { rows } = await tx.execute<{ ok: boolean }>(
    sql`select public.app_has_role('hr', true) as ok`,
  );
  if (!rows[0].ok) {
    throw new AccessDeniedError("전사 범위 HR 담당자만 바꿀 수 있습니다.", {
      action: "ats.notice.template",
      targetType: "ats_notice_template",
    });
  }
  const kind = checkKind(given);
  const text = checkText(input);
  const stale = () =>
    new AtsError("CONFLICT", "그사이 안내 메일 글이 바뀌었습니다. 새로 고쳐 확인해 주세요.");
  try {
    if (input.version === 0) {
      await tx.transaction((sp) => sp.insert(atsNoticeTemplates).values({ kind, ...text }));
    } else {
      const saved = await tx
        .update(atsNoticeTemplates)
        .set({ ...text, version: input.version + 1 })
        .where(
          and(eq(atsNoticeTemplates.kind, kind), eq(atsNoticeTemplates.version, input.version)),
        )
        .returning({ kind: atsNoticeTemplates.kind });
      if (saved.length === 0) throw stale();
    }
  } catch (error) {
    throw ["23505", "40001"].includes(sqlCode(error) ?? "") ? stale() : error;
  }
  await recordAudit(tx, {
    action: "ats.notice.template",
    targetType: "ats_notice_template",
    detail: { kind, version: input.version + 1 },
  });
}

// ---- 공고의 안내 메일 화면 ----

// 지금 결과를 알리지 않은 지원자. 실패했거나 보내는 중인 것도 아직 알리지 않은 것으로 센다.
export const untoldCount = (
  stage: "passed" | "rejected",
) => sql<number>`(count(*) filter (where stage = ${stage} and not exists (
  select 1 from ats_notices n where n.application_id = ats_applications.id
    and n.stage_version = ats_applications.stage_version and n.kind = ats_applications.stage
    and n.status in ('sent', 'mocked', 'direct'))))::int`;

// 한 번에 보이는 사람 수. 아직 알리지 않은 사람부터 보이므로 보내면 다음 사람이 올라온다.
const SHOWN = 100;

export async function noticeDesk(tx: Tx, postingId: string, given: string) {
  const posting = await reviewPosting(tx, postingId, "ats.notice.list");
  const kind = isNoticeKind(given) ? given : "rejected";
  const tenant = await getTenant(tx);
  const { stages } = await readStages(tx, postingId);
  const rows = await tx
    .select({
      id: atsApplications.id,
      stage: atsApplications.stage,
      version: atsApplications.stageVersion,
      confirmed: sql<boolean>`${atsApplications.emailConfirmedAt} is not null`,
    })
    .from(atsApplications)
    .where(eq(atsApplications.postingId, postingId))
    .orderBy(atsApplications.receivedAt, atsApplications.id);
  const mine = sql`${atsNotices.applicationId} in (select id from ats_applications where posting_id = ${postingId}::uuid)`;
  const stuck = sql<boolean>`${atsNotices.status} = 'sending' and ${atsNotices.triedAt} < ${STUCK}`;
  const lasts = new Map(
    (
      await tx
        .selectDistinctOn([atsNotices.applicationId, atsNotices.stageVersion], {
          id: atsNotices.id,
          applicationId: atsNotices.applicationId,
          version: atsNotices.stageVersion,
          attempts: atsNotices.attempts,
          status: atsNotices.status,
          at: atsNotices.triedAt,
          stuck,
        })
        .from(atsNotices)
        .where(and(eq(atsNotices.kind, kind), mine))
        .orderBy(atsNotices.applicationId, atsNotices.stageVersion, desc(atsNotices.createdAt))
    ).map((n) => [`${n.applicationId}:${n.version}`, n]),
  );
  // 결과 통보는 지금 결과와 같은 사람에게만, 나머지 안내는 아직 결과가 없는 사람에게만 보낸다.
  const all = rows
    .filter((r) => (isResultNotice(kind) ? r.stage === kind : !isDecided(r.stage)))
    .map((r) => {
      const last = lasts.get(`${r.id}:${r.version}`);
      // unknown: 보내다 서버가 멈춰 나갔는지 모른다. 이미 받았을 수 있다.
      const state: "ready" | "told" | "sending" | "retry" | "unknown" = !last
        ? "ready"
        : last.status === "failed"
          ? "retry"
          : last.stuck
            ? "unknown"
            : last.status === "sending"
              ? "sending"
              : "told";
      return {
        id: r.id,
        version: r.version,
        stage: stageName(stages, r.stage),
        confirmed: r.confirmed,
        state,
        // 지연·전형 안내는 여러 번 보낼 수 있다.
        can: state !== "sending" && (state !== "told" || !isResultNotice(kind)),
        seen: mark(last),
        lastAt: last?.at ?? null,
      };
    });
  const waiting = (x: (typeof all)[number]) => x.state !== "told";
  // 이미 알린 사람은 오래된 순서로 두어, 여러 번 보내는 안내도 모두에게 차례가 온다.
  const told = all.filter((x) => !waiting(x)).sort((a, b) => Number(a.lastAt) - Number(b.lastAt));
  const shown = [...all.filter(waiting), ...told].slice(0, SHOWN);
  const history = await tx
    .select({
      id: atsNotices.id,
      applicationId: atsNotices.applicationId,
      kind: atsNotices.kind,
      status: atsNotices.status,
      sealed: atsNotices.sealed,
      at: atsNotices.triedAt,
      stuck,
    })
    .from(atsNotices)
    .where(mine)
    .orderBy(desc(atsNotices.createdAt), atsNotices.id)
    .limit(100);
  // 화면에 보일 사람의 이름만 푼다.
  const ids = [...new Set([...shown.map((x) => x.id), ...history.map((x) => x.applicationId)])];
  const names = new Map<string, string>();
  const keys = ids.length > 0 ? keysOrRefuse() : null;
  if (keys) {
    const sealed = await tx
      .select({ id: atsApplications.id, sealed: atsApplications.sealed })
      .from(atsApplications)
      .where(inArray(atsApplications.id, ids));
    for (const r of sealed) {
      names.set(r.id, open<Answers>(r.sealed, tenant.id, [r.id, "application"], keys).name);
    }
  }
  return {
    company: tenant.name,
    title: posting.title,
    kind,
    people: shown.map((x) => ({ ...x, name: names.get(x.id) ?? "" })),
    hidden: all.length - shown.length,
    counts: {
      passed: rows.filter((r) => r.stage === "passed").length,
      rejected: rows.filter((r) => r.stage === "rejected").length,
      open: rows.filter((r) => !isDecided(r.stage)).length,
    },
    template: (await noticeTemplates(tx)).find((x) => x.kind === kind) as Written,
    history: history.map((n) => ({
      id: n.id,
      name: names.get(n.applicationId) ?? "",
      kind: n.kind,
      status: n.stuck ? ("unknown" as const) : n.status,
      at: n.at,
      ...open<Written>(n.sealed, tenant.id, [n.applicationId, "notice", n.id], keys as Keys),
    })),
  };
}

// ---- 보내기 ----

// seen: 화면에서 본 그 사람의 마지막 안내. 그사이 다른 HR이 보냈으면 달라진다.
type Target = { id: string; version: number; seen: string };

// 그 사람의 지금 단계에 남길 안내 한 줄. 실패했거나 결과를 모르는 것이 있으면 그 줄을 이어 쓴다.
async function saveNotice(
  tx: Tx,
  input: {
    id: string;
    version: number;
    seen: string;
    kind: NoticeKind;
    status: "sending" | "direct";
    words: Written;
  },
  tenantId: string,
  keys: Keys,
) {
  const { id, version, seen, kind, status, words } = input;
  const [last] = await tx
    .select({
      id: atsNotices.id,
      attempts: atsNotices.attempts,
      status: atsNotices.status,
      retry: sql<boolean>`${atsNotices.status} = 'failed' or (${atsNotices.status} = 'sending' and ${atsNotices.triedAt} < ${STUCK})`,
    })
    .from(atsNotices)
    .where(
      and(
        eq(atsNotices.applicationId, id),
        eq(atsNotices.kind, kind),
        eq(atsNotices.stageVersion, version),
      ),
    )
    .orderBy(desc(atsNotices.createdAt))
    .limit(1);
  if (mark(last) !== seen) throw changed();
  const again = last?.retry ? last : undefined;
  const noticeId = again?.id ?? crypto.randomUUID();
  const attempt = (again?.attempts ?? 0) + 1;
  const sealed = sealJson(words, tenantId, [id, "notice", noticeId], keys);
  try {
    if (again) {
      const saved = await tx
        .update(atsNotices)
        .set({ sealed, status, attempts: attempt })
        .where(and(eq(atsNotices.id, noticeId), eq(atsNotices.attempts, again.attempts)))
        .returning({ id: atsNotices.id });
      if (saved.length === 0) throw changed();
    } else {
      await tx.insert(atsNotices).values({
        id: noticeId,
        applicationId: id,
        kind,
        stageVersion: version,
        status,
        sealed,
      });
    }
  } catch (error) {
    throw ["23505", "40001"].includes(sqlCode(error) ?? "") ? changed() : error;
  }
  return { noticeId, attempt };
}

// 한 사람이라도 보낼 수 없으면 아무에게도 보내지 않는다. 자리를 먼저 남기므로 두 사람이 함께 눌러도 한 번만 나간다.
async function reserve(
  tx: Tx,
  postingId: string,
  input: Written & { kind: string; targets: Target[]; unconfirmed: boolean },
  given?: Keys,
) {
  const posting = await reviewPosting(tx, postingId, "ats.notice.send");
  // 보낼 수 없는 설정이면 자리를 남기지 않는다. 실제 발송은 따로 승인받아 연다.
  if (emailDeliveryConfig().mode !== "mock") {
    throw new AtsError(
      "BUSY",
      "지금은 안내 메일을 보낼 수 없습니다. 시스템 관리자에게 알려 주세요.",
    );
  }
  const kind = checkKind(input.kind);
  const text = checkText(input);
  const ids = [...new Set(input.targets.map((x) => x.id))].sort();
  if (ids.length === 0) throw invalid("받을 지원자를 선택해 주세요.");
  if (ids.length > NOTICE.people) {
    throw invalid(`한 번에 ${NOTICE.people}명까지 보낼 수 있습니다. 나눠서 보내 주세요.`);
  }
  if (ids.length !== input.targets.length || !ids.every((id) => UUID_RE.test(id))) {
    throw invalid("받을 지원자를 다시 선택해 주세요.");
  }
  const rows = await tx
    .select()
    .from(atsApplications)
    .where(and(eq(atsApplications.postingId, postingId), inArray(atsApplications.id, ids)));
  if (rows.length !== ids.length) {
    throw new AtsError("NOT_FOUND", "지원서를 찾을 수 없습니다.");
  }
  const unconfirmed = rows.filter((r) => r.emailConfirmedAt === null).length;
  if (unconfirmed > 0 && !input.unconfirmed) {
    throw invalid(
      `이메일을 확인하지 않은 지원자가 ${unconfirmed}명 있습니다. 주소가 틀렸을 수 있으니 확인한 뒤 "그래도 보내기"에 표시해 주세요.`,
    );
  }
  const tenant = await getTenant(tx);
  const keys = given ?? keysOrRefuse();
  const out: { id: string; attempt: number; applicationId: string; to: string; mail: Written }[] =
    [];
  for (const id of ids) {
    const row = rows.find((r) => r.id === id) as (typeof rows)[number];
    if (row.stageVersion !== input.targets.find((x) => x.id === id)?.version) throw changed();
    const answers = open<Answers>(row.sealed, tenant.id, [id, "application"], keys);
    const words = { name: answers.name, posting: posting.title, company: tenant.name };
    const mail = {
      subject: fillNotice(text.subject, words),
      body: fillNotice(text.body, words),
    };
    if (mail.subject.length > NOTICE.subject * 2 || mail.body.length > NOTICE.body * 2) {
      throw invalid("{이름}, {공고}, {회사}를 바꿔 넣으면 글이 너무 길어집니다. 줄여 주세요.");
    }
    const { noticeId, attempt } = await saveNotice(
      tx,
      {
        id,
        version: row.stageVersion,
        seen: input.targets.find((x) => x.id === id)?.seen ?? "",
        kind,
        status: "sending",
        words: mail,
      },
      tenant.id,
      keys,
    );
    // 보내다 멈춰도 누가 보내려 했는지 남는다.
    await recordAudit(tx, {
      action: "ats.notice.start",
      targetType: "ats_application",
      targetId: id,
      detail: { postingId, kind, attempt },
    });
    out.push({ id: noticeId, attempt, applicationId: id, to: answers.email, mail });
  }
  return { kind, company: tenant.name, list: out };
}

// 전화처럼 메일이 아닌 방법으로 결과를 알린 것을 남긴다. 메일로 알린 것과 같이 결과가 잠기고 공고를 종료할 수 있다.
export async function recordDirectNotice(
  tx: Tx,
  postingId: string,
  input: Target & { kind: string; memo: string },
  given?: Keys,
) {
  await reviewPosting(tx, postingId, "ats.notice.direct");
  const kind = checkKind(input.kind);
  if (!isResultNotice(kind)) throw invalid("합격이나 불합격 통보만 직접 알렸음으로 남깁니다.");
  if (!UUID_RE.test(input.id)) throw invalid("지원자를 선택해 주세요.");
  const memo = clean(input.memo, "알린 방법", NOTICE.memo, true);
  if (!memo) throw invalid("언제 어떻게 알렸는지 적어 주세요.");
  const [row] = await tx
    .select({ stage: atsApplications.stage, version: atsApplications.stageVersion })
    .from(atsApplications)
    .where(and(eq(atsApplications.postingId, postingId), eq(atsApplications.id, input.id)));
  if (!row) throw new AtsError("NOT_FOUND", "지원서를 찾을 수 없습니다.");
  const stale = () =>
    new AtsError(
      "CONFLICT",
      "그사이 단계가 바뀌었거나 이미 알린 지원자입니다. 기록하지 않았습니다. 새로 고쳐 확인해 주세요.",
    );
  if (row.version !== input.version || row.stage !== kind) throw stale();
  const tenant = await getTenant(tx);
  const words = { subject: "직접 알렸음", body: memo };
  const { attempt } = await saveNotice(
    tx,
    { id: input.id, version: row.version, seen: input.seen, kind, status: "direct", words },
    tenant.id,
    given ?? keysOrRefuse(),
  ).catch((error) => {
    throw error instanceof AtsError ? stale() : error;
  });
  await recordAudit(tx, {
    action: "ats.notice.direct",
    targetType: "ats_application",
    targetId: input.id,
    detail: { postingId, kind, attempt },
  });
}

export async function sendNotices(
  run: Run,
  postingId: string,
  input: Written & { kind: string; targets: Target[]; unconfirmed: boolean },
  sender: EmailSender = sendEmail,
  keys?: Keys,
) {
  const { kind, company, list } = await run((tx) => reserve(tx, postingId, input, keys));
  // unknown: 나갔는지, 또는 결과가 저장됐는지 확인하지 못한 사람
  const count = { sent: 0, mocked: 0, failed: 0, unknown: 0 };
  for (const [i, x] of list.entries()) {
    const own = and(
      eq(atsNotices.id, x.id),
      eq(atsNotices.attempts, x.attempt),
      eq(atsNotices.status, "sending"),
    );
    try {
      // 보내기 직전에 권한과 자리를 다시 본다. 오래 걸려 다른 사람이 다시 보낼 수 있게 됐으면 보내지 않는다.
      const live = await run((tx) =>
        tx
          .select({ id: atsNotices.id })
          .from(atsNotices)
          .where(and(own, sql`${atsNotices.triedAt} > now() - interval '9 minutes'`)),
      );
      if (live.length === 0) {
        count.unknown++;
        continue;
      }
    } catch {
      // 권한을 잃었거나 DB에 닿지 않는다. 기록할 수 없으면 더 보내지 않는다.
      count.unknown += list.length - i;
      break;
    }
    let status: Exclude<NoticeStatus, "sending" | "direct"> = "failed";
    try {
      // 한 명씩 따로 보내 다른 지원자가 보이지 않는다.
      status = await sender(applicantNoticeEmail(x.to, { company, ...x.mail }));
    } catch {
      // 주소나 공급자 응답은 기록하지 않는다.
    }
    try {
      const saved = await run(async (tx) => {
        const rows = await tx
          .update(atsNotices)
          .set({ status })
          .where(own)
          .returning({ id: atsNotices.id });
        // 너무 늦어 다른 사람이 다시 보냈거나 직접 알렸음으로 남겼다.
        if (rows.length === 0) return false;
        await recordAudit(tx, {
          action: "ats.notice.send",
          targetType: "ats_application",
          targetId: x.applicationId,
          detail: { postingId, kind, status, attempt: x.attempt },
        });
        return true;
      });
      count[saved ? status : "unknown"]++;
    } catch {
      count.unknown++;
    }
  }
  return count;
}
