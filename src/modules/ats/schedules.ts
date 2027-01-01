// 2-3d-2 면접 시간(PRD 5.2 T4, 5.10 X2). 면접관이 가능한 시간을 표시하고, HR이 확인한 시간만 지원자가 고른다.
// DB(0074)가 같은 규칙을 다시 막는다.
import { and, desc, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { emailDeliveryConfig } from "@/config/env";
import type { Tx } from "@/db/client";
import { localDateTimeToUtc } from "@/modules/attendance";
import {
  AccessDeniedError,
  hashToken,
  newSessionToken,
  recordAudit,
  withContext,
} from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { type EmailSender, sendEmail } from "@/modules/email/sender";
import { interviewBookedEmail, interviewTimesEmail } from "@/modules/email/templates";
import { isSubscribed, requireSubscribed } from "@/modules/subscription";
import { keysOrRefuse, open, reviewPosting } from "./applicants";
import type { Answers } from "./applications";
import { type Envelope, sealJson } from "./crypto";
import { codeOf, dbError } from "./interviewers";
import { interviewsOf } from "./labels";
import {
  atsApplications,
  atsInterviewAssignments,
  atsInterviewHours,
  atsScheduleSlots,
  atsSchedules,
} from "./schema";
import { AtsError, clean, invalid, UUID_RE } from "./service";
import { readStages } from "./stages";
import {
  addMinutes,
  type Busy,
  clashing,
  freeStarts,
  LOCAL_TIME,
  SCHEDULE,
  timeLabel,
} from "./times";

type Run = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
type Keys = ReturnType<typeof keysOrRefuse>;
type Plan = { place: string; message: string };
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

// 회사 시간대의 글("2027-01-05T14:00")로 바꾼다.
function toLocal(at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
function toInstant(local: string, timezone: string) {
  const at = LOCAL_TIME.test(local)
    ? localDateTimeToUtc(local.slice(0, 10), local.slice(11), timezone)
    : null;
  // 2월 30일처럼 없는 날짜는 다른 날로 밀리므로 되돌려 견준다.
  if (!at || Number.isNaN(at.getTime()) || toLocal(at, timezone) !== local) {
    throw invalid("날짜와 시간을 다시 확인해 주세요.");
  }
  return at;
}
// 줄을 고치기 전에 부른다(0074의 잠금 순서).
const lockTimes = (tx: Tx) => tx.execute(sql`select public.app_ats_schedule_lock()`);
const date = (value: Date | string) => new Date(value);

// ---- 면접관의 가능한 시간 ----

async function requireHours(tx: Tx) {
  await requireSubscribed(tx, "ats");
  const { rows } = await tx.execute<{ ok: boolean }>(
    sql`select public.app_ats_keeps_hours() as ok`,
  );
  if (!rows[0].ok) {
    throw new AccessDeniedError("면접관으로 정해진 직원만 가능한 시간을 표시할 수 있습니다.", {
      action: "ats.interview.hours",
      targetType: "user",
    });
  }
}

const myTimes = async (tx: Tx) =>
  (
    await tx.execute<{
      assignment_id: string;
      schedule_id: string;
      starts_at: Date | string;
      ends_at: Date | string;
      booked: boolean;
      sealed: Envelope | null;
    }>(sql`select * from public.app_ats_my_times()`)
  ).rows;

// monday: 보여 줄 주의 월요일("2027-01-04"). 범위를 벗어나면 이번 주를 보인다.
export async function hoursDesk(tx: Tx, monday: string) {
  await requireHours(tx);
  const { timezone } = await getTenant(tx);
  const now = toLocal(new Date(), timezone);
  const today = `${now.slice(0, 10)}T00:00`;
  const weekday = (new Date(`${today}Z`).getUTCDay() + 6) % 7;
  const first = addMinutes(today, -weekday * 1440);
  const weeks = Array.from({ length: SCHEDULE.weeks }, (_, i) =>
    addMinutes(first, i * 7 * 1440).slice(0, 10),
  );
  const week = weeks.includes(monday) ? monday : weeks[0];
  const from = toInstant(`${week}T00:00`, timezone);
  const to = toInstant(addMinutes(`${week}T00:00`, 7 * 1440), timezone);
  const rows = await tx
    .select({ at: atsInterviewHours.startsAt })
    .from(atsInterviewHours)
    .where(and(gte(atsInterviewHours.startsAt, from), lt(atsInterviewHours.startsAt, to)))
    .orderBy(atsInterviewHours.startsAt);
  // 제안했거나 정해진 시간의 칸
  const locked = new Map<string, "booked" | "proposed">();
  for (const t of await myTimes(tx)) {
    const end = toLocal(date(t.ends_at), timezone);
    const start = toLocal(date(t.starts_at), timezone);
    const cell = `${start.slice(0, 14)}${start.slice(14) < "30" ? "00" : "30"}`;
    for (let at = cell; at < end; at = addMinutes(at, 30)) {
      if (t.booked || !locked.has(at)) locked.set(at, t.booked ? "booked" : "proposed");
    }
  }
  return {
    week,
    weeks,
    now,
    hours: rows.map((r) => toLocal(r.at, timezone)),
    locked: [...locked].map(([at, kind]) => ({ at, kind })),
  };
}

// 보고 있던 한 주만 바꾼다. 지난 시간은 그대로 둔다.
export async function saveHours(tx: Tx, input: { week: string; hours: string[] }) {
  await requireHours(tx);
  await lockTimes(tx);
  const desk = await hoursDesk(tx, input.week);
  if (desk.week !== input.week) throw invalid("주를 다시 선택해 주세요.");
  const { timezone } = await getTenant(tx);
  const end = addMinutes(`${desk.week}T00:00`, 7 * 1440);
  const wanted = [...new Set(input.hours)].filter((h) => h > desk.now).sort();
  const ok = (h: string) =>
    LOCAL_TIME.test(h) &&
    h >= `${desk.week}T00:00` &&
    h < end &&
    Number(h.slice(11, 13)) >= SCHEDULE.from &&
    Number(h.slice(11, 13)) < SCHEDULE.to &&
    ["00", "30"].includes(h.slice(14));
  if (!wanted.every(ok)) throw invalid("시간을 다시 선택해 주세요.");
  const had = desk.hours.filter((h) => h > desk.now);
  const gone = had.filter((h) => !wanted.includes(h));
  const added = wanted.filter((h) => !had.includes(h));
  if (gone.length > 0) {
    try {
      await tx.delete(atsInterviewHours).where(
        inArray(
          atsInterviewHours.startsAt,
          gone.map((h) => toInstant(h, timezone)),
        ),
      );
    } catch (error) {
      if (dbError(error).constraint !== "ats_hour_used") throw error;
      throw new AtsError(
        "CONFLICT",
        "지원자에게 제안했거나 정해진 시간은 뺄 수 없습니다. 바꿔야 하면 채용 담당자에게 알려 주세요.",
      );
    }
  }
  if (added.length > 0) {
    await tx
      .insert(atsInterviewHours)
      .values(added.map((h) => ({ startsAt: toInstant(h, timezone) })))
      .onConflictDoNothing();
  }
  if (gone.length + added.length > 0) {
    await recordAudit(tx, {
      action: "ats.interview.hours",
      targetType: "ats_interview_hours",
      detail: { week: desk.week, added: added.length, removed: gone.length },
    });
  }
  return { count: wanted.length };
}

// 내 면접의 정해진 시간과 장소. 면접 평가 목록에 붙인다.
export async function myInterviewTimes(tx: Tx) {
  const rows = (await myTimes(tx)).filter((t) => t.booked && t.sealed);
  if (rows.length === 0) return new Map<string, { at: string; place: string }>();
  const { id, timezone } = await getTenant(tx);
  const keys = keysOrRefuse();
  return new Map(
    rows.map((t) => [
      t.assignment_id,
      {
        at: `${timeLabel(toLocal(date(t.starts_at), timezone))}~${toLocal(date(t.ends_at), timezone).slice(11)}`,
        place: open<Plan>(t.sealed as Envelope, id, [t.schedule_id, "schedule"], keys).place,
      },
    ]),
  );
}

export async function keepsHours(tx: Tx) {
  if (!(await isSubscribed(tx, "ats"))) return false;
  const { rows } = await tx.execute<{ ok: boolean }>(
    sql`select public.app_ats_keeps_hours() as ok`,
  );
  return rows[0].ok;
}

// ---- 공고의 면접 시간 화면 ----

// 이 면접의 면접관이 표시한 시간과 이미 정해진 면접
async function roundTimes(tx: Tx, postingId: string, round: number, timezone: string) {
  const { rows } = await tx.execute<{
    user_id: string | null;
    starts_at: Date | string;
    ends_at: Date | string | null;
    application_id: string | null;
  }>(sql`select * from public.app_ats_round_hours(${postingId}::uuid, ${round}::integer)`);
  const local = (value: Date | string) => toLocal(date(value), timezone);
  const hours: { user: string; start: string }[] = [];
  const busy: Busy[] = [];
  for (const t of rows) {
    const user = t.user_id ?? "";
    const start = local(t.starts_at);
    if (t.ends_at === null) hours.push({ user, start });
    else busy.push({ user, start, end: local(t.ends_at), applicationId: t.application_id });
  }
  return { hours, busy };
}
const MAIL_LOST_MS = 10 * 60_000;

export async function scheduleDesk(tx: Tx, postingId: string, given: number, ring?: Keys) {
  const posting = await reviewPosting(tx, postingId, "ats.schedule.list");
  const interviews = interviewsOf((await readStages(tx, posting.id)).stages);
  const interview = interviews.find((x) => x.round === given) ?? interviews[0];
  if (!interview) return null;
  const { round } = interview;
  const tenant = await getTenant(tx);
  const { timezone } = tenant;
  const people = await tx
    .select({
      id: atsApplications.id,
      version: atsApplications.stageVersion,
      sealed: atsApplications.sealed,
      confirmed: sql<boolean>`${atsApplications.emailConfirmedAt} is not null`,
    })
    .from(atsApplications)
    .where(
      and(eq(atsApplications.postingId, posting.id), eq(atsApplications.interviewRound, round)),
    )
    .orderBy(atsApplications.receivedAt, atsApplications.id);
  const assigned = await tx
    .select({
      applicationId: atsInterviewAssignments.applicationId,
      userId: atsInterviewAssignments.userId,
    })
    .from(atsInterviewAssignments)
    .where(
      and(
        eq(atsInterviewAssignments.postingId, posting.id),
        eq(atsInterviewAssignments.round, round),
        isNull(atsInterviewAssignments.endedAt),
      ),
    );
  const current = new Map(
    (
      await tx
        .select()
        .from(atsSchedules)
        .where(
          and(
            eq(atsSchedules.postingId, posting.id),
            eq(atsSchedules.round, round),
            ne(atsSchedules.status, "canceled"),
          ),
        )
    ).map((s) => [`${s.applicationId}:${s.stageVersion}`, s]),
  );
  const { rows: staff } = await tx.execute<{
    user_id: string;
    name: string | null;
    available: boolean;
  }>(
    // 공고 명단에 없이 직접 배정된 면접관도 있어 지원자마다 찾는다.
    sql`select i.user_id, i.name, bool_or(i.available) as available from ats_applications a
      cross join lateral public.app_ats_interviewers(a.id) i
      where a.posting_id = ${posting.id}::uuid and a.interview_round = ${round}::integer
      group by i.user_id, i.name order by i.name, i.user_id`,
  );
  const { hours, busy } = await roundTimes(tx, posting.id, round, timezone);
  const ids = new Set(assigned.map((a) => a.userId));
  const keys = ring ?? (people.length > 0 ? keysOrRefuse() : null);
  return {
    round,
    interviews: interviews.map(({ round: r, name }) => ({ round: r, name })),
    ended: posting.status === "ended",
    now: toLocal(new Date(), timezone),
    staff: staff
      .filter((s) => ids.has(s.user_id))
      .map((s) => ({ id: s.user_id, name: s.name ?? "이름 없음", available: s.available })),
    hours,
    busy,
    people: people.map((p) => {
      const s = current.get(`${p.id}:${p.version}`);
      const staffIds = assigned.filter((a) => a.applicationId === p.id).map((a) => a.userId);
      return {
        id: p.id,
        version: p.version,
        name: open<Answers>(p.sealed, tenant.id, [p.id, "application"], keys as Keys).name,
        confirmed: p.confirmed,
        staff: staffIds,
        seen: s?.id ?? "",
        schedule: s
          ? {
              status:
                s.status === "proposed" && s.replyBy <= new Date()
                  ? ("late" as const)
                  : (s.status as "proposed" | "booked" | "asked"),
              // 보내다 서버가 멈추면 받았는지 알 수 없다.
              mail:
                s.mail === "sending" && Date.now() - s.createdAt.getTime() > MAIL_LOST_MS
                  ? ("unknown" as const)
                  : s.mail,
              bookedMail:
                s.startsAt &&
                !s.bookedMail &&
                s.answeredAt &&
                Date.now() - s.answeredAt.getTime() > MAIL_LOST_MS
                  ? ("unknown" as const)
                  : s.bookedMail,
              // 정한 뒤 면접관을 바꾸거나 단계를 되돌려 다른 면접과 겹친 때
              clash:
                s.startsAt !== null &&
                clashing(toLocal(s.startsAt, timezone), s.minutes, staffIds, busy, [p.id]).length >
                  0,
              at: s.startsAt ? timeLabel(toLocal(s.startsAt, timezone), s.minutes) : null,
              replyBy: timeLabel(toLocal(s.replyBy, timezone)),
              ask: s.ask
                ? open<{ ask: string }>(s.ask, tenant.id, [s.id, "ask"], keys as Keys).ask
                : null,
              ...open<Plan>(s.sealed, tenant.id, [s.id, "schedule"], keys as Keys),
            }
          : null,
      };
    }),
  };
}

// ---- 시간 제안하기 ----

type Proposal = {
  round: number;
  // seen: 화면에서 본 그 사람의 지금 제안. 그사이 지원자가 고르거나 다른 HR이 제안했으면 막는다.
  targets: { id: string; version: number; seen: string; status: string }[];
  minutes: number;
  starts: string[];
  replyDays: number;
  place: string;
  message: string;
  // 면접관이 모두 가능하다고 표시한 시간이 아닌데도 HR이 알고 넣은 시간
  outside: string[];
  unconfirmed: boolean;
};
const changed = () =>
  new AtsError(
    "CONFLICT",
    "그사이 지원자가 시간을 골랐거나 단계가 바뀌었습니다. 아무에게도 보내지 않았습니다. 새로 고쳐 확인해 주세요.",
  );

// 정해졌다가 취소됐는데 지원자가 아직 모르는 시간. 취소를 알리는 메일이 실패했으면 그 앞까지 거슬러 본다.
async function untold(tx: Tx, applicationId: string, round: number, timezone: string) {
  const rows = await tx
    .select({
      startsAt: atsSchedules.startsAt,
      minutes: atsSchedules.minutes,
      mail: atsSchedules.mail,
    })
    .from(atsSchedules)
    .where(and(eq(atsSchedules.applicationId, applicationId), eq(atsSchedules.round, round)))
    .orderBy(desc(atsSchedules.createdAt));
  for (const x of rows) {
    if (x.startsAt) {
      return x.startsAt > new Date() ? timeLabel(toLocal(x.startsAt, timezone), x.minutes) : null;
    }
    if (x.mail === "sent" || x.mail === "mocked") return null;
  }
  return null;
}

async function reserve(tx: Tx, postingId: string, input: Proposal, given?: Keys) {
  const posting = await reviewPosting(tx, postingId, "ats.schedule.propose");
  // 실제 발송은 따로 승인받아 연다.
  if (emailDeliveryConfig().mode !== "mock") {
    throw new AtsError(
      "BUSY",
      "지금은 안내 메일을 보낼 수 없습니다. 시스템 관리자에게 알려 주세요.",
    );
  }
  if (posting.status === "ended") throw new AtsError("CONFLICT", "종료한 공고입니다.");
  const { stages } = await readStages(tx, posting.id);
  const interview = interviewsOf(stages).find((x) => x.round === input.round);
  if (!interview) throw invalid("면접을 다시 선택해 주세요.");
  const minutes = SCHEDULE.minutes.find((m) => m === input.minutes);
  if (!minutes) throw invalid("걸리는 시간을 선택해 주세요.");
  const days = SCHEDULE.replyDays.find((d) => d === input.replyDays);
  if (!days) throw invalid("답할 기한을 선택해 주세요.");
  const plan: Plan = {
    place: clean(input.place, "장소나 화상 주소", SCHEDULE.place),
    message: clean(input.message, "안내 글", SCHEDULE.message, true),
  };
  if (!plan.place) throw invalid("면접 장소나 화상 주소를 적어 주세요.");
  const tenant = await getTenant(tx);
  const starts = [...new Set(input.starts)].sort();
  if (starts.length === 0) throw invalid("제안할 시간을 하나 이상 골라 주세요.");
  if (starts.length > SCHEDULE.slots) {
    throw invalid(`시간은 ${SCHEDULE.slots}개까지 제안할 수 있습니다.`);
  }
  const at = starts.map((s) => toInstant(s, tenant.timezone));
  const now = Date.now();
  if (at.some((x) => x.getTime() <= now)) throw invalid("이미 지난 시간이 있습니다.");
  if (at.some((x) => x.getTime() > now + 90 * 86_400_000)) {
    throw invalid("면접 시간은 90일 안에서 골라 주세요.");
  }
  if (at.some((x) => x.getTime() % 300_000 !== 0)) throw invalid("시간은 5분 단위로 적어 주세요.");
  const ids = [...new Set(input.targets.map((x) => x.id))].sort();
  if (ids.length === 0) throw invalid("시간을 제안할 지원자를 골라 주세요.");
  if (ids.length > SCHEDULE.people) {
    throw invalid(`한 번에 ${SCHEDULE.people}명까지 보낼 수 있습니다. 나눠서 보내 주세요.`);
  }
  if (ids.length !== input.targets.length || !ids.every((id) => UUID_RE.test(id))) {
    throw invalid("지원자를 다시 골라 주세요.");
  }
  const rows = await tx
    .select()
    .from(atsApplications)
    .where(and(eq(atsApplications.postingId, posting.id), inArray(atsApplications.id, ids)));
  if (rows.length !== ids.length) throw new AtsError("NOT_FOUND", "지원서를 찾을 수 없습니다.");
  const unconfirmed = rows.filter((r) => r.emailConfirmedAt === null).length;
  if (unconfirmed > 0 && !input.unconfirmed) {
    throw invalid(
      `이메일을 확인하지 않은 지원자가 ${unconfirmed}명 있습니다. 주소가 틀렸을 수 있으니 확인한 뒤 "그래도 보내기"에 표시해 주세요.`,
    );
  }
  const keys = given ?? keysOrRefuse();
  await lockTimes(tx);
  // 화면을 본 뒤 면접관이 시간을 뺐거나 바뀌었으면 멈추고 다시 보게 한다.
  const staff = (
    await tx
      .selectDistinct({ id: atsInterviewAssignments.userId })
      .from(atsInterviewAssignments)
      .where(
        and(
          inArray(atsInterviewAssignments.applicationId, ids),
          eq(atsInterviewAssignments.round, input.round),
          isNull(atsInterviewAssignments.endedAt),
        ),
      )
  ).map((x) => x.id);
  const times = await roundTimes(tx, posting.id, input.round, tenant.timezone);
  const free = freeStarts(staff, times.hours, times.busy, minutes, ids);
  if (starts.some((s) => !free.includes(s) && !input.outside.includes(s))) {
    throw new AtsError(
      "CONFLICT",
      "그사이 면접관의 가능한 시간이 바뀌었습니다. 아무에게도 보내지 않았습니다. 새로 고쳐 확인해 주세요.",
    );
  }
  const list: {
    id: string;
    applicationId: string;
    name: string;
    to: string;
    token: string;
    previous: string | null;
  }[] = [];
  const replyBy = new Date(now + days * 86_400_000);
  const before = new Map<string, string | null>();
  try {
    // 함께 고른 사람의 앞 제안을 모두 거둔 다음 새로 제안해야 서로의 옛 시간에 막히지 않는다.
    for (const id of ids) {
      const row = rows.find((r) => r.id === id) as (typeof rows)[number];
      const target = input.targets.find((x) => x.id === id) as Proposal["targets"][number];
      if (row.stageVersion !== target.version || row.interviewRound !== input.round) {
        throw changed();
      }
      const [live] = await tx
        .select({
          id: atsSchedules.id,
          status: atsSchedules.status,
        })
        .from(atsSchedules)
        .where(
          and(
            eq(atsSchedules.applicationId, id),
            eq(atsSchedules.stageVersion, row.stageVersion),
            ne(atsSchedules.status, "canceled"),
          ),
        );
      if ((live?.id ?? "") !== target.seen || (live?.status ?? "") !== target.status) {
        throw changed();
      }
      if (live) {
        // 지원자가 그사이 고르지 않은 때만 거둔다.
        const canceled = await tx
          .update(atsSchedules)
          .set({ status: "canceled" })
          .where(and(eq(atsSchedules.id, live.id), eq(atsSchedules.status, live.status)))
          .returning({ id: atsSchedules.id });
        if (canceled.length === 0) throw changed();
      }
      before.set(id, await untold(tx, id, input.round, tenant.timezone));
    }
    for (const id of ids) {
      const row = rows.find((r) => r.id === id) as (typeof rows)[number];
      const answers = open<Answers>(row.sealed, tenant.id, [id, "application"], keys);
      const token = newSessionToken();
      const scheduleId = crypto.randomUUID();
      await tx.insert(atsSchedules).values({
        id: scheduleId,
        applicationId: id,
        postingId: posting.id,
        round: input.round,
        stageVersion: row.stageVersion,
        minutes,
        sealed: sealJson(plan, tenant.id, [scheduleId, "schedule"], keys),
        replyBy,
        linkHash: hashToken(token),
      });
      await tx.insert(atsScheduleSlots).values(at.map((startsAt) => ({ scheduleId, startsAt })));
      await recordAudit(tx, {
        action: "ats.schedule.propose",
        targetType: "ats_application",
        targetId: id,
        detail: { postingId: posting.id, scheduleId, round: input.round, slots: at.length },
      });
      list.push({
        id: scheduleId,
        applicationId: id,
        name: answers.name,
        to: answers.email,
        token,
        previous: before.get(id) ?? null,
      });
    }
  } catch (error) {
    if (dbError(error).constraint === "ats_slot_taken") {
      throw new AtsError(
        "CONFLICT",
        "다른 면접이 이미 정해진 시간이 있어 아무에게도 보내지 않았습니다. 새로 고쳐 다시 골라 주세요.",
      );
    }
    throw ["23505", "40001"].includes(codeOf(error)) ? changed() : error;
  }
  return {
    list,
    company: tenant.name,
    title: posting.title,
    round: interview.name,
    message: plan.message,
    replyBy: timeLabel(toLocal(replyBy, tenant.timezone)),
  };
}

export async function proposeTimes(
  run: Run,
  postingId: string,
  input: Proposal,
  sender: EmailSender = sendEmail,
  keys?: Keys,
) {
  const { list, ...words } = await run((tx) => reserve(tx, postingId, input, keys));
  const count = { mocked: 0, sent: 0, failed: 0 };
  // 시험 환경에서는 메일이 나가지 않으므로 HR 화면에서 링크를 연다.
  const links: { name: string; path: string }[] = [];
  // 앞 시간은 취소됐는데 새 메일이 나가지 않은 사람
  const lost: string[] = [];
  for (const x of list) {
    const path = interviewPath(x.token);
    let mail: "sent" | "mocked" | "failed" = "failed";
    try {
      mail = await sender(
        interviewTimesEmail(x.to, {
          ...words,
          name: x.name,
          previous: x.previous,
          path,
        }),
      );
    } catch {
      // 주소나 공급자 응답은 기록하지 않는다.
    }
    count[mail]++;
    if (mail === "failed" && x.previous) lost.push(x.name);
    if (mail === "mocked") links.push({ name: x.name, path });
    // 적지 못하면 "보내는 중"으로 남고, HR이 다시 제안할 수 있다.
    await run(async (tx) => {
      await lockTimes(tx);
      await tx
        .update(atsSchedules)
        .set({ mail })
        .where(and(eq(atsSchedules.id, x.id), eq(atsSchedules.mail, "sending")));
      await recordAudit(tx, {
        action: "ats.schedule.mail",
        targetType: "ats_application",
        targetId: x.applicationId,
        detail: { postingId, scheduleId: x.id, mail },
      });
    }).catch(() => undefined);
  }
  return { ...count, links, lost };
}

const interviewPath = (token: string) => `/interview#token=${token}`;

// ---- 지원자가 메일 링크에서 하는 일(로그인 없음) ----

const goneLink = () =>
  new AtsError(
    "NOT_FOUND",
    "지금 쓸 수 없는 링크입니다. 가장 최근에 받은 메일의 링크를 열거나 채용 담당자에게 문의해 주세요.",
  );

type ViewRow = {
  id: string;
  application_id: string;
  title: string;
  round: number;
  round_name: string;
  minutes: number;
  sealed: Envelope;
  reply_by: Date | string;
  status: "proposed" | "booked" | "asked";
  starts_at: Date | string | null;
  slots: string;
  applicant: Envelope;
};

export class InterviewLink {
  constructor(
    private readonly db: Parameters<typeof withContext>[0],
    private readonly opts: { today?: string; sender?: EmailSender; keys?: Keys } = {},
  ) {}

  private async inside<T>(token: unknown, fn: (tx: Tx, hash: string, row: ViewRow) => Promise<T>) {
    if (typeof token !== "string" || !TOKEN_RE.test(token)) throw goneLink();
    const hash = hashToken(token);
    const found = await this.db.execute(sql`select app_ats_schedule_tenant(${hash}) as id`);
    const tenant = (found.rows[0] as { id: string | null }).id;
    if (!tenant) throw goneLink();
    return withContext(
      this.db,
      tenant,
      { kind: "system" },
      async (tx) => {
        if (!(await isSubscribed(tx, "ats"))) throw goneLink();
        return fn(tx, hash, await this.row(tx, hash));
      },
      { today: this.opts.today },
    );
  }

  private async row(tx: Tx, hash: string) {
    // 드라이버마다 배열 모양이 달라 시간은 JSON 글로 받는다.
    const { rows } = await tx.execute<ViewRow>(
      sql`select id, application_id, title, round, round_name, minutes, sealed, reply_by, status, starts_at, to_json(slots)::text as slots, applicant
        from public.app_ats_schedule_view(${hash})`,
    );
    if (!rows[0]) throw goneLink();
    return rows[0];
  }

  private async show(tx: Tx, row: ViewRow) {
    const tenant = await getTenant(tx);
    const keys = this.opts.keys ?? keysOrRefuse();
    const local = (value: Date | string) => toLocal(date(value), tenant.timezone);
    return {
      company: tenant.name,
      title: row.title,
      round: row.round_name,
      minutes: row.minutes,
      timezone: tenant.timezone,
      status:
        row.status === "proposed" && date(row.reply_by) <= new Date()
          ? ("late" as const)
          : row.status,
      replyBy: local(row.reply_by),
      at: row.starts_at ? local(row.starts_at) : null,
      past: row.starts_at !== null && date(row.starts_at) <= new Date(),
      slots: (JSON.parse(row.slots) as string[]).map((s) => local(s)),
      ...open<Plan>(row.sealed, tenant.id, [row.id, "schedule"], keys),
    };
  }

  view(token: unknown) {
    return this.inside(token, (tx, _hash, row) => this.show(tx, row));
  }

  // 시간을 고르면 확인 메일에 일정 파일을 붙여 보낸다.
  async book(token: unknown, start: unknown) {
    const done = await this.inside(token, async (tx, hash, row) => {
      const tenant = await getTenant(tx);
      if (typeof start !== "string") throw invalid("시간을 골라 주세요.");
      const at = toInstant(start, tenant.timezone);
      const { rows } = await tx.execute<{ result: string }>(
        sql`select public.app_ats_schedule_answer(${hash}, ${at.toISOString()}::timestamptz, null) as result`,
      );
      const { result } = rows[0];
      if (result === "gone") throw goneLink();
      if (result === "late") {
        throw new AtsError(
          "CONFLICT",
          "답할 기한이 지났습니다. 아래에서 다른 시간을 부탁해 주세요.",
        );
      }
      if (result === "taken") {
        throw new AtsError(
          "CONFLICT",
          "방금 다른 분이 고른 시간이거나 지난 시간입니다. 다른 시간을 골라 주세요.",
        );
      }
      if (result === "done") {
        throw new AtsError("CONFLICT", "이미 답한 면접입니다. 새로 고쳐 확인해 주세요.");
      }
      const view = await this.show(tx, await this.row(tx, hash));
      if (result === "same") return { view, mail: null };
      await recordAudit(tx, {
        action: "ats.schedule.book",
        targetType: "ats_application",
        targetId: row.application_id,
        detail: { scheduleId: row.id, startsAt: at.toISOString() },
      });
      const keys = this.opts.keys ?? keysOrRefuse();
      const answers = open<Answers>(
        row.applicant,
        tenant.id,
        [row.application_id, "application"],
        keys,
      );
      return {
        view,
        mail: {
          id: `${row.application_id}-${row.round}`,
          hash,
          to: answers.email,
          name: answers.name,
          at,
        },
      };
    });
    let delivered = true;
    if (done.mail) {
      const { view, mail } = done;
      let sent: "sent" | "mocked" | "failed" = "failed";
      try {
        sent = await (this.opts.sender ?? sendEmail)(
          interviewBookedEmail(mail.to, {
            id: mail.id,
            name: mail.name,
            company: view.company,
            title: view.title,
            round: view.round,
            place: view.place,
            when: timeLabel(view.at as string, view.minutes),
            start: mail.at,
            minutes: view.minutes,
            path: interviewPath(String(token)),
          }),
        );
      } catch {
        // 시간은 정해졌다. 메일만 나가지 않았다고 화면에 알린다.
        delivered = false;
      }
      // 적지 못해도 시간은 정해졌다.
      await this.inside(token, (tx) =>
        tx.execute(sql`select public.app_ats_schedule_mailed(${mail.hash}, ${sent})`),
      ).catch(() => undefined);
    }
    return { ...done.view, delivered };
  }

  // 맞는 시간이 없거나 바꾸고 싶으면 부탁만 한다. 이미 고른 시간은 HR이 다시 제안할 때까지 그대로다(T5).
  ask(token: unknown, text: unknown) {
    return this.inside(token, async (tx, hash, row) => {
      const ask = clean(typeof text === "string" ? text : "", "가능한 시간", SCHEDULE.ask, true);
      if (!ask) throw invalid("가능한 날짜와 시간을 적어 주세요.");
      const tenant = await getTenant(tx);
      const keys = this.opts.keys ?? keysOrRefuse();
      const sealed = JSON.stringify(sealJson({ ask }, tenant.id, [row.id, "ask"], keys));
      const { rows } = await tx.execute<{ result: string }>(
        sql`select public.app_ats_schedule_answer(${hash}, null, ${sealed}::jsonb) as result`,
      );
      if (rows[0].result === "gone") throw goneLink();
      if (rows[0].result !== "ok") {
        throw new AtsError(
          "CONFLICT",
          "이미 부탁했거나 지난 면접입니다. 급하면 채용 담당자에게 연락해 주세요.",
        );
      }
      await recordAudit(tx, {
        action: "ats.schedule.ask",
        targetType: "ats_application",
        targetId: row.application_id,
        detail: { scheduleId: row.id },
      });
      return this.show(tx, await this.row(tx, hash));
    });
  }
}
