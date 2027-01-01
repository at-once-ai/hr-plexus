// 2-3b 채용 페이지와 지원 접수(PRD 5.2 B1~B12). 로그인하지 않은 지원자의 처리만 다룬다.
// 지원서는 시스템 문맥(사용자 없음)에서만 읽고 쓰며 0063의 RLS와 트리거가 같은 규칙을 다시 막는다.
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { and, asc, eq, sql } from "drizzle-orm";
import { atsApplyMode, atsKeys, atsProxyToken, emailDeliveryConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { hashToken, newSessionToken, recordAudit, todayOf, withContext } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { ContractError, convertPdf } from "@/modules/econtract";
import { type EmailSender, sendEmail } from "@/modules/email/sender";
import { applicationConfirmEmail, careerConfirmPath } from "@/modules/email/templates";
import { isSubscribed } from "@/modules/subscription";
import { lookupKey, seal, sealJson } from "./crypto";
import {
  APPLY_LIMITS,
  type ApplicationForm,
  type ApplicationInput,
  CAREER_SLUG,
  CAREER_YEARS,
  FILES,
  FORM_FIELDS,
  GRADUATIONS,
  LAST_DEGREES,
  LINK_DAYS,
  MAX_MAILS,
  NOTICE_VERSION,
  shownSections,
} from "./labels";
import {
  type PictureKind,
  photoPlace,
  readBrand,
  readCover,
  readFlow,
  readPhotos,
  readPicture,
} from "./looks";
import { atsApplicationFiles, atsApplicationPages, atsApplications, atsPostings } from "./schema";
import { AtsError, clean, contentOf, invalid } from "./service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_UPLOADS = 12;
const MAX_PENDING_FILES = 300;

const closedPage = () =>
  new AtsError("NOT_FOUND", "채용 페이지를 찾을 수 없습니다. 주소를 다시 확인해 주세요.");
const closedPosting = () =>
  new AtsError("NOT_FOUND", "접수가 끝났거나 없는 공고입니다. 공고 목록을 다시 확인해 주세요.");
const changedPosting = () =>
  new AtsError(
    "CONFLICT",
    "작성하는 동안 공고가 바뀌었습니다. 위의 공고 내용을 다시 확인한 뒤 내 주세요. 쓴 내용은 그대로 있습니다.",
  );
// 화면은 GONE을 받으면 쓴 내용을 둔 채 새 지원서로 다시 낸다.
const again = (reason: string) =>
  new AtsError("GONE", `${reason} 쓴 내용은 그대로 있으니 "지원서 내기"를 다시 눌러 주세요.`);
const goneTicket = () => again("작성 시간이 지났습니다.");
const alreadyReceived = () =>
  new AtsError("CONFLICT", "이미 접수한 지원서입니다. 다시 내지 않아도 됩니다.");
const busy = () => new AtsError("BUSY", "지금 처리하는 파일이 많습니다. 잠시 뒤 다시 내 주세요.");
const sqlCode = (error: unknown) => {
  const e = error as { code?: string; cause?: { code?: string } };
  return e.cause?.code ?? e.code;
};
const goneLink = () =>
  new AtsError(
    "NOT_FOUND",
    "링크가 만료됐거나 새 링크로 바뀌었습니다. 가장 최근에 받은 메일의 링크를 열어 주세요. 확인하지 않아도 접수한 지원서는 그대로입니다.",
  );

// 신뢰 프록시가 알려 준 주소만 쓴다. 증명이 없으면 모두 같은 곳으로 센다.
export function clientKey(headers: Headers) {
  const expected = Buffer.from(atsProxyToken() ?? "");
  const received = Buffer.from(headers.get("x-ats-proxy-token") ?? "");
  const ip = headers.get("x-ats-client-ip") ?? "";
  const trusted =
    expected.length > 0 &&
    received.length === expected.length &&
    timingSafeEqual(received, expected) &&
    isIP(ip) > 0;
  if (!trusted) return "unknown";
  if (isIP(ip) === 4) return ip;
  // IPv6는 한 사람이 받는 /64를 하나로 세고, IPv4를 감싼 주소는 IPv4로 센다.
  const [head, tail] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split("::");
  const groups = (part?: string) =>
    part ? part.split(":").map((g) => Number.parseInt(g, 16)) : [];
  const [left, right] = [groups(head), groups(tail)];
  const all = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  if (all.slice(0, 5).every((g) => g === 0) && all[5] === 0xffff) {
    return [all[6] >> 8, all[6] & 255, all[7] >> 8, all[7] & 255].join(".");
  }
  return `${all
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}

// 첨부 처리 자리. 파일을 읽기 전에 잡아 메모리에 두는 파일 수를 제한하고, 같은 지원서는 한 번에 하나만 받는다.
// 그림으로 바꾸는 일은 채용 전체에서 하나씩 해서 전자계약이 쓸 자리를 남긴다.
const MAX_HELD = 6;
const READ_MS = 60_000;
// 지원서 → 접속 주소
const held = new Map<string, string>();
let converting: Promise<unknown> = Promise.resolve();
async function holding<T>(ticket: string, client: string, fn: () => Promise<T>) {
  // 한 곳에서 자리를 모두 차지하지 못하게 접속 주소마다 둘까지만 받는다.
  const same = [...held.values()].filter((c) => c === client).length;
  if (held.has(ticket) || held.size >= MAX_HELD || (client !== "unknown" && same >= 2)) {
    throw busy();
  }
  held.set(ticket, client);
  try {
    return await fn();
  } finally {
    held.delete(ticket);
  }
}
// 일부러 천천히 보내 자리를 붙잡지 못하게 읽는 시간을 제한한다.
async function withinTime<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(invalid("파일을 받는 데 너무 오래 걸립니다. 연결을 확인하고 다시 내 주세요.")),
      ms,
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
function inTurn<T>(fn: () => Promise<T>) {
  const run = converting.then(fn);
  converting = run.catch(() => {});
  return run;
}

// 회사 소개와 복지는 공고마다 게시할 때 고정한 것을 쓰므로 지금 설정값은 내보내지 않는다.
async function publicBrand(tx: Tx) {
  const { color, hasLogo, version } = await readBrand(tx);
  return { color, hasLogo, version };
}

const phoneDigits = (value: string) => value.replace(/\D/g, "");

export type Answers = {
  name: string;
  email: string;
  phone: string;
  career: string;
  education: string;
  coverLetter: string;
  // 고른 답(L3). 2-3h-6 전에 낸 지원서에는 없다.
  careerYears?: string;
  degree?: string;
  graduation?: string;
  // 공고를 나중에 고쳐도 무엇에 답했는지 알 수 있게 질문을 함께 둔다.
  answers: { label: string; value: string }[];
};

export function checkAnswers(form: ApplicationForm, input: ApplicationInput): Answers {
  const text = (value: unknown, label: string, max: number, multiline = false) => {
    if (typeof value !== "string") throw invalid(`${label}을(를) 다시 입력해 주세요.`);
    return clean(value, label, max, multiline);
  };
  const name = text(input.name, "이름", APPLY_LIMITS.name);
  if (!name) throw invalid("이름을 입력해 주세요.");
  const email = text(input.email, "이메일", APPLY_LIMITS.email).toLowerCase();
  if (!/^[^\s@<>(),;:"\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) {
    throw invalid("이메일을 다시 확인해 주세요. 예: name@example.com");
  }
  const phone = text(input.phone, "휴대폰", APPLY_LIMITS.phone);
  if (!/^\+?[\d\s-]+$/.test(phone) || !/^\d{9,15}$/.test(phoneDigits(phone))) {
    throw invalid("휴대폰 번호를 다시 확인해 주세요. 예: 010-1234-5678");
  }
  const choose = (key: "career" | "education", value: unknown, label: string, options: object) => {
    if (form[key] === "off") return "";
    // 고르는 칸이 없던 때 연 화면이다. 그 화면에서는 고를 수 없으니 새로 열게 한다.
    if (value === undefined && form[key] === "required") {
      throw invalid("지원서 양식이 바뀌었습니다. 쓴 내용을 옮겨 둔 뒤 새로 고쳐 주세요.");
    }
    if (value === undefined || value === "") {
      if (form[key] === "required") throw invalid(`${label}을(를) 골라 주세요.`);
      return "";
    }
    if (typeof value !== "string" || !Object.hasOwn(options, value)) {
      throw invalid(`${label}을(를) 다시 골라 주세요.`);
    }
    return value;
  };
  const careerYears = choose("career", input.careerYears, "총 경력", CAREER_YEARS);
  const degree = choose("education", input.degree, "최종 학력", LAST_DEGREES);
  const studied = degree !== "" && degree !== "none";
  const graduation = studied ? choose("education", input.graduation, "졸업 상태", GRADUATIONS) : "";
  if (studied && !graduation) throw invalid("졸업 상태를 골라 주세요.");
  const field = (key: "career" | "education" | "coverLetter", nothing = false) => {
    const value = text(input[key], FORM_FIELDS[key], APPLY_LIMITS[key], true);
    // 받지 않기로 한 항목은 보내도 저장하지 않는다.
    if (form[key] === "off") return "";
    if (form[key] === "required" && !value && !nothing) {
      throw invalid(`${FORM_FIELDS[key]}은(는) 꼭 적어야 합니다.`);
    }
    return value;
  };
  if (!Array.isArray(input.answers) || input.answers.length !== form.questions.length) {
    throw changedPosting();
  }
  const answers = form.questions.map((q, i) => {
    const value = text(
      input.answers[i],
      `"${q.label}" 답`,
      q.long ? APPLY_LIMITS.long : APPLY_LIMITS.short,
      q.long,
    );
    if (q.required && !value) throw invalid(`"${q.label}" 질문에 답해 주세요.`);
    return { label: q.label, value };
  });
  return {
    name,
    email,
    phone,
    careerYears,
    degree,
    graduation,
    // 경력이 없거나 고등학교 졸업 전이면 자세히 적을 내용이 없을 수 있다.
    career: field("career", careerYears === "new"),
    education: field("education", degree === "none"),
    coverLetter: field("coverLetter"),
    answers,
  };
}

// 한 번에 조금씩 지워 접수를 오래 기다리게 하지 않는다.
async function purgeSome(db: Pick<Tx, "execute">) {
  const { rows } = await db.execute(sql`select app_ats_purge_unconfirmed() as n`);
  return Number((rows[0] as { n: number }).n);
}
export async function purgeUnconfirmedApplications(db: Pick<Tx, "execute">) {
  let total = 0;
  for (let n = 1; n > 0; total += n) n = await purgeSome(db);
  return total;
}

type Options = {
  today?: string;
  sender?: EmailSender;
  // 시험에서만 넣는다
  keys?: ReturnType<typeof atsKeys>;
  readMs?: number;
};

export class CareerIntake {
  constructor(
    private readonly db: Db,
    private readonly opts: Options = {},
  ) {}

  private async inside<T>(slug: unknown, fn: (tx: Tx, tenant: string) => Promise<T>) {
    if (atsApplyMode() === "disabled" || typeof slug !== "string" || !CAREER_SLUG.test(slug)) {
      throw closedPage();
    }
    const found = await this.db.execute(sql`select app_career_tenant(${slug}) as id`);
    const tenant = (found.rows[0] as { id: string | null }).id;
    if (!tenant) throw closedPage();
    return withContext(
      this.db,
      tenant,
      { kind: "system" },
      async (tx) => {
        if (!(await isSubscribed(tx, "ats"))) throw closedPage();
        return fn(tx, tenant);
      },
      { today: this.opts.today },
    );
  }

  private async openPostings(tx: Tx, id?: string) {
    const today = await todayOf(tx);
    const rows = await tx
      .select()
      .from(atsPostings)
      .where(
        and(
          eq(atsPostings.status, "published"),
          sql`(${atsPostings.closesOn} is null or ${atsPostings.closesOn} >= ${today}::date)`,
          id === undefined ? undefined : eq(atsPostings.id, id),
        ),
      )
      .orderBy(sql`${atsPostings.publishedAt} desc`, asc(atsPostings.id))
      .limit(300);
    // 조직, 정원 계획, 작성자는 밖으로 내보내지 않는다(B2).
    return rows.map((row) => ({
      id: row.id,
      version: row.version,
      content: contentOf(row),
      shared: { companyIntro: row.companyIntro, benefits: row.benefits },
      retentionDays: row.retentionDays ?? 0,
    }));
  }

  page(slug: string) {
    return this.inside(slug, async (tx) => ({
      company: (await getTenant(tx)).name,
      brand: await publicBrand(tx),
      postings: (await this.openPostings(tx)).map(({ id, content }) => ({
        id,
        title: content.title,
        tagline: content.tagline,
        employmentType: content.employmentType,
        workLocation: content.workLocation,
        closesOn: content.closesOn,
      })),
    }));
  }

  posting(slug: string, id: string) {
    return this.inside(slug, async (tx) => {
      const [posting] = UUID_RE.test(id) ? await this.openPostings(tx, id) : [];
      if (!posting) throw closedPosting();
      const { shared, content, ...rest } = posting;
      return {
        company: (await getTenant(tx)).name,
        brand: await publicBrand(tx),
        cover: await readCover(tx, posting.id),
        flow: await readFlow(tx, posting.id),
        // 꺼 둔 칸의 글과 사진은 내보내지 않는다(K1).
        sections: shownSections({ ...content, ...shared }, await readPhotos(tx, posting.id)),
        posting: { ...rest, content: { ...content, teamIntro: "", spaceIntro: "" } },
      };
    });
  }

  // 로고, 대표 이미지, 사진. 채용 페이지나 공고가 보이는 동안에만 주고, 꺼 둔 칸의 사진은 주지 않는다.
  picture(slug: string, kind: PictureKind, id: string) {
    return this.inside(slug, async (tx) => {
      if (kind === "cover" && (!UUID_RE.test(id) || (await this.openPostings(tx, id)).length === 0))
        throw closedPosting();
      if (kind === "photo") {
        const place = await photoPlace(tx, id);
        const [posting] = place ? await this.openPostings(tx, place.postingId) : [];
        if (!place || !posting?.content.sections.includes(place.section)) throw closedPosting();
      }
      const image = await readPicture(tx, kind, id);
      if (!image) throw closedPosting();
      return image;
    });
  }

  company(slug: string) {
    return this.inside(slug, async (tx) => (await getTenant(tx)).name);
  }

  // 지원서를 작성 중 상태로 저장한다. 첨부까지 올린 뒤 finish에서 접수한다. ticket은 화면이 만든 값이라 같은 요청이 겹쳐도 하나만 남는다(R15).
  async apply(
    slug: unknown,
    client: string,
    input: {
      postingId: unknown;
      version: unknown;
      ticket: unknown;
      consent: unknown;
      // 지원자가 화면에서 본 안내 문구의 버전(B7)
      notice: unknown;
    } & {
      application: ApplicationInput;
    },
  ) {
    const { postingId, version, ticket, application } = input;
    if (typeof ticket !== "string" || !TOKEN_RE.test(ticket)) throw goneTicket();
    if (typeof postingId !== "string" || !UUID_RE.test(postingId)) throw closedPosting();
    if (input.consent !== true) throw invalid("개인정보 안내를 읽고 동의해 주세요.");
    if (input.notice !== NOTICE_VERSION) {
      throw invalid(
        "개인정보 안내가 바뀌었습니다. 쓴 내용을 다른 곳에 옮겨 둔 뒤 화면을 새로 고쳐 다시 확인해 주세요.",
      );
    }
    const keys = this.opts.keys ?? atsKeys();
    // 형식부터 확인하고 횟수를 센다. 거부한 횟수도 남도록 저장과 따로 처리한다.
    const ticketHash = hashToken(ticket);
    const checked = await this.inside(slug, async (tx, id) => {
      // 접수됐는데 응답만 끊겨 다시 낸 경우다. 그사이 공고가 바뀌거나 마감됐어도 접수됐다고 알린다.
      const [sent] = await tx
        .select()
        .from(atsApplications)
        .where(
          and(eq(atsApplications.ticketHash, ticketHash), eq(atsApplications.status, "received")),
        );
      if (sent) return { left: sent.emailConfirmedAt ? 0 : MAX_MAILS - sent.mails };
      const [posting] = await this.openPostings(tx, postingId);
      if (!posting) throw closedPosting();
      if (posting.version !== version) throw changedPosting();
      return { answers: checkAnswers(posting.content.form, application), tenant: id };
    });
    if ("left" in checked) return { received: true, left: checked.left };
    const { answers, tenant } = checked;
    const rate = await this.db.execute(
      sql`select app_career_rate(${tenant}::uuid, ${lookupKey(keys.lookup, "ip", client)},
        ${lookupKey(keys.lookup, "rate-email", answers.email)}) as ok`,
    );
    if (!(rate.rows[0] as { ok: boolean }).ok) {
      throw new AtsError("LIMITED", "지원 요청이 많습니다. 잠시 뒤 다시 시도해 주세요.");
    }
    // 정리는 매일 처리에서도 하므로 실패해도 접수를 막지 않는다.
    await purgeSome(this.db).catch(() => 0);
    await this.inside(slug, async (tx) => {
      const [before] = await tx
        .select()
        .from(atsApplications)
        .where(eq(atsApplications.ticketHash, ticketHash))
        .for("update");
      if (before?.status === "received") throw alreadyReceived();
      if (before && (before.postingId !== postingId || before.expiresAt <= new Date())) {
        throw goneTicket();
      }
      const id = before?.id ?? crypto.randomUUID();
      const values = {
        postingVersion: version as number,
        sealed: sealJson(answers, tenant, [id, "application"], keys),
        emailKey: lookupKey(keys.lookup, `email:${tenant}`, answers.email),
        phoneKey: lookupKey(keys.lookup, `phone:${tenant}`, phoneDigits(answers.phone)),
        noticeVersion: NOTICE_VERSION,
      };
      try {
        await tx.transaction(async (sp) => {
          if (before) {
            await sp
              .update(atsApplications)
              .set({ ...values, consentedAt: sql`now()` })
              .where(eq(atsApplications.id, id));
            await sp.delete(atsApplicationFiles).where(eq(atsApplicationFiles.applicationId, id));
          } else {
            await sp.insert(atsApplications).values({ id, postingId, ticketHash, ...values });
          }
        });
      } catch (error) {
        throw refused(error) ?? error;
      }
    });
    return { received: false, left: MAX_MAILS };
  }

  private async mine(tx: Tx, ticket: unknown) {
    const [row] =
      typeof ticket === "string" && TOKEN_RE.test(ticket)
        ? await tx
            .select()
            .from(atsApplications)
            .where(
              and(
                eq(atsApplications.ticketHash, hashToken(ticket)),
                sql`(${atsApplications.status} = 'received' or ${atsApplications.expiresAt} > clock_timestamp())`,
              ),
            )
            .for("update")
        : [];
    if (!row) throw goneTicket();
    const [posting] = await tx.select().from(atsPostings).where(eq(atsPostings.id, row.postingId));
    if (posting.status === "ended") throw closedPosting();
    return { row, posting };
  }

  private async draft(tx: Tx, ticket: unknown) {
    const found = await this.mine(tx, ticket);
    if (found.row.status === "received") throw alreadyReceived();
    return found;
  }

  // 첨부 하나를 그림으로 바꿔 저장한다(B6). 바꾸는 동안에는 DB를 잡아 두지 않는다.
  async attach(
    slug: unknown,
    client: string,
    ticket: unknown,
    fileNo: unknown,
    read: () => Promise<{ name: string; bytes: Uint8Array }>,
    signal?: AbortSignal,
  ) {
    if (!Number.isInteger(fileNo) || (fileNo as number) < 1 || (fileNo as number) > FILES.max) {
      throw invalid(`첨부 파일은 ${FILES.max}개까지 올릴 수 있습니다.`);
    }
    if (typeof ticket !== "string" || !TOKEN_RE.test(ticket)) throw goneTicket();
    return holding(hashToken(ticket), client, () =>
      this.store(slug, client, ticket, fileNo as number, read, signal),
    );
  }

  private async store(
    slug: unknown,
    client: string,
    ticket: string,
    fileNo: number,
    read: () => Promise<{ name: string; bytes: Uint8Array }>,
    signal?: AbortSignal,
  ) {
    const keys = this.opts.keys ?? atsKeys();
    // 파일을 읽기 전에 올릴 수 있는 지원서인지 확인하고 횟수를 센다.
    await this.inside(slug, async (tx) => {
      const { row, posting } = await this.draft(tx, ticket);
      if (posting.form.attachments === "off") {
        throw invalid("이 공고는 첨부 파일을 받지 않습니다.");
      }
      if (row.uploads >= MAX_UPLOADS) throw again("파일을 여러 번 올려 새로 내야 합니다.");
      // 내다 만 첨부가 DB를 채우지 못하게 회사마다 상한을 둔다(B8).
      const { rows } = await tx.execute(
        sql`select count(*)::int as n from ats_application_files f
          join ats_applications a on a.id = f.application_id where a.status = 'unconfirmed'`,
      );
      if (Number((rows[0] as { n: number }).n) >= MAX_PENDING_FILES) {
        throw new AtsError(
          "LIMITED",
          "지금은 첨부 파일을 더 받을 수 없습니다. 몇 시간 뒤 다시 내거나 회사에 문의해 주세요.",
        );
      }
      await tx
        .update(atsApplications)
        .set({ uploads: row.uploads + 1 })
        .where(eq(atsApplications.id, row.id));
    });
    const rate = await this.db.execute(
      sql`select app_career_file_rate(${lookupKey(keys.lookup, "ip", client)}) as ok`,
    );
    if (!(rate.rows[0] as { ok: boolean }).ok) {
      throw new AtsError("LIMITED", "첨부 요청이 많습니다. 잠시 뒤 다시 시도해 주세요.");
    }
    const { name: given, bytes } = await withinTime(read(), this.opts.readMs ?? READ_MS);
    const name = clean(given.replace(/\p{Cc}/gu, " "), "파일 이름", 200) || "첨부.pdf";
    let file: Awaited<ReturnType<typeof convertPdf>>;
    try {
      file = await inTurn(() =>
        convertPdf(bytes, { tenant: "careers", user: hashToken(ticket) }, signal),
      );
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      if (error.code !== "CONFLICT") throw invalid(`${name}: ${error.message}`);
      // 자리가 없어 바꾸지 못한 것은 올린 횟수에서 뺀다.
      await this.inside(slug, async (tx) => {
        const { row } = await this.draft(tx, ticket);
        await tx
          .update(atsApplications)
          .set({ uploads: Math.max(row.uploads - 1, 0) })
          .where(eq(atsApplications.id, row.id));
      });
      throw busy();
    }
    await this.inside(slug, async (tx, tenant) => {
      const { row } = await this.draft(tx, ticket);
      const at = { applicationId: row.id, fileNo };
      await tx
        .delete(atsApplicationFiles)
        .where(
          and(
            eq(atsApplicationFiles.applicationId, row.id),
            eq(atsApplicationFiles.fileNo, at.fileNo),
          ),
        );
      const pages = file.pages.map(({ width, height, hash }) => ({ width, height, hash }));
      await tx.insert(atsApplicationFiles).values({
        ...at,
        pageCount: pages.length,
        sealed: sealJson(
          { name, fileHash: file.fileHash, omitted: file.omitted, pages },
          tenant,
          [row.id, "file", at.fileNo],
          keys,
        ),
      });
      for (const [i, page] of file.pages.entries()) {
        await tx.insert(atsApplicationPages).values({
          ...at,
          page: i + 1,
          sealed: seal(page.image, tenant, [row.id, "page", at.fileNo, i + 1], keys),
        });
      }
    });
    return { name, pages: file.pages.length, omitted: file.omitted };
  }

  // 지원서를 접수하고 이메일 확인 메일을 보낸다(B3). 접수한 뒤 다시 부르면 메일만 다시 보내고 앞 링크는 끊는다(B4).
  async finish(slug: unknown, ticket: unknown, email: unknown, files: unknown) {
    const token = newSessionToken();
    const keys = this.opts.keys ?? atsKeys();
    const sent = await this.inside(slug, async (tx, tenant) => {
      const { row, posting } = await this.mine(tx, ticket);
      // 주소를 다시 풀지 않도록 화면이 보낸 이메일이 지원서와 같은지만 견준다.
      const to = typeof email === "string" ? email.trim().toLowerCase() : "";
      if (lookupKey(keys.lookup, `email:${tenant}`, to) !== row.emailKey) {
        if (row.status !== "received") throw goneTicket();
        throw invalid(
          '앞서 접수한 지원서의 이메일과 다릅니다. 바꾼 이메일로 내려면 "고쳐서 다시 내기"를 눌러 주세요.',
        );
      }
      const saved = await tx
        .select({ no: atsApplicationFiles.fileNo })
        .from(atsApplicationFiles)
        .where(eq(atsApplicationFiles.applicationId, row.id));
      const received = row.status === "received";
      if (!received && saved.length !== files) {
        throw invalid("첨부 파일이 모두 올라가지 않았습니다. 다시 내 주세요.");
      }
      if (!received && posting.form.attachments === "required" && saved.length === 0) {
        throw invalid("첨부 파일을 하나 이상 올려 주세요.");
      }
      if (row.emailConfirmedAt) {
        throw new AtsError(
          "CONFLICT",
          "이메일을 이미 확인했습니다. 메일을 다시 받지 않아도 됩니다.",
        );
      }
      if (row.mails >= MAX_MAILS) {
        throw invalid(
          `확인 메일은 ${MAX_MAILS}번까지 보낼 수 있습니다. 접수한 지원서는 그대로입니다.`,
        );
      }
      try {
        await tx
          .update(atsApplications)
          .set({
            status: "received",
            linkHash: hashToken(token),
            mails: row.mails + 1,
            expiresAt: sql`now() + make_interval(days => ${LINK_DAYS})`,
          })
          .where(eq(atsApplications.id, row.id));
      } catch (error) {
        // 내는 사이 공고가 종료됐다.
        throw sqlCode(error) === "23514" ? closedPosting() : error;
      }
      if (!received) {
        await recordAudit(tx, {
          action: "ats.application.receive",
          targetType: "ats_application",
          targetId: row.id,
          detail: { postingId: row.postingId },
        });
      }
      return {
        to,
        company: (await getTenant(tx)).name,
        title: posting.title,
        left: MAX_MAILS - row.mails - 1,
      };
    });
    const path = careerConfirmPath(String(slug), token);
    let delivered = true;
    try {
      const { to, company, title } = sent;
      await (this.opts.sender ?? sendEmail)(
        applicationConfirmEmail(to, { company, title, path, days: LINK_DAYS }),
      );
    } catch {
      // 주소나 공급자 응답은 기록하지 않는다.
      delivered = false;
    }
    return {
      delivered,
      left: sent.left,
      // 시험 환경에서는 메일이 나가지 않으므로 화면에서 링크를 연다. 운영에서는 접수가 열리지 않는다(B12).
      testPath: atsApplyMode() === "mock" && emailDeliveryConfig().mode === "mock" ? path : null,
    };
  }

  // 링크에서 확인하면 이메일이 본인 것임을 남긴다. 접수와는 상관없고, 다시 열어도 같은 결과를 보여 준다.
  confirm(slug: unknown, token: unknown) {
    return this.inside(slug, async (tx) => {
      const [row] =
        typeof token === "string" && TOKEN_RE.test(token)
          ? await tx
              .select()
              .from(atsApplications)
              .where(
                and(
                  eq(atsApplications.linkHash, hashToken(token)),
                  eq(atsApplications.status, "received"),
                ),
              )
              .for("update")
          : [];
      if (!row || (!row.emailConfirmedAt && row.expiresAt <= new Date())) throw goneLink();
      if (!row.emailConfirmedAt) {
        await tx
          .update(atsApplications)
          .set({ emailConfirmedAt: sql`now()` })
          .where(eq(atsApplications.id, row.id));
      }
      const [posting] = await tx
        .select({ title: atsPostings.title })
        .from(atsPostings)
        .where(eq(atsPostings.id, row.postingId));
      return { company: (await getTenant(tx)).name, title: posting.title };
    });
  }
}

// DB가 막은 이유를 지원자에게 보일 말로 바꾼다.
function refused(error: unknown) {
  const code = sqlCode(error);
  if (code === "40001") return changedPosting();
  if (code === "23505") {
    return new AtsError("CONFLICT", "같은 지원서를 처리하고 있습니다. 잠시 뒤 다시 내 주세요.");
  }
  return code === "23514" ? goneTicket() : null;
}
