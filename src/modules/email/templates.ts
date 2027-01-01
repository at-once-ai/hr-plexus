import { emailDeliveryConfig } from "@/config/env";
import type { TransactionalEmail } from "./sender";

export type LinkPurpose = "invite" | "reset";

export function accountLinkEmail(
  to: string,
  token: string,
  purpose: LinkPurpose,
): TransactionalEmail {
  const config = emailDeliveryConfig();
  if (config.mode === "disabled") throw new Error("EMAIL_DELIVERY_DISABLED");
  const path = purpose === "invite" ? "/account/activate" : "/password-reset";
  const url = new URL(path, config.appOrigin);
  // Keep bearer tokens out of HTTP request lines, proxy logs, and referrer headers.
  url.hash = `token=${token}`;
  const link = url.toString();
  const subject = purpose === "invite" ? "HR PLEXUS 계정 초대" : "HR PLEXUS 비밀번호 재설정";
  const heading = purpose === "invite" ? "계정 초대" : "비밀번호 재설정";
  const text = `${heading}\n\n아래 링크에서 ${purpose === "invite" ? "계정을 활성화하고 비밀번호를 설정" : "새 비밀번호를 설정"}하세요.\n${link}\n\n이 링크는 24시간 동안 유효하며 한 번만 사용할 수 있습니다. 요청하지 않았다면 이 메일을 무시하세요.`;
  const html = `<!doctype html><html lang="ko"><body><main><h1>${heading}</h1><p>아래 버튼에서 ${purpose === "invite" ? "계정을 활성화하고 비밀번호를 설정" : "새 비밀번호를 설정"}하세요.</p><p><a href="${link}">${heading}</a></p><p>이 링크는 24시간 동안 유효하며 한 번만 사용할 수 있습니다. 요청하지 않았다면 이 메일을 무시하세요.</p></main></body></html>`;
  return { to, subject, text, html };
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// 링크 값은 주소의 # 뒤에 두어 서버와 프록시의 접속 기록에 남지 않게 한다.
export const externalLinkPath = (token: string) => `/sign#token=${token}`;

// 계약 안내. 제목과 본문에는 이름·금액·계약 내용을 넣지 않는다(PRD 5.8 U6). 열려면 로그인해야 한다.
// 완료되면 서명본 PDF를 첨부한다(D1). file이 "too_large"이면 커서 첨부하지 못한 것이다(D2).
export function contractLinkEmail(
  to: string,
  // batch면 id는 묶음 번호이고 회사 서명자가 한 번에 서명하는 화면으로 연결한다.
  // link가 있으면 회사 계정이 없는 상대방에게 보내는 링크 값이다.
  input: {
    id: string;
    kind: "turn" | "completed";
    company: string;
    batch?: boolean;
    link?: string;
    solo?: boolean;
    file?: { name: string; content: Uint8Array } | "too_large";
  },
): TransactionalEmail {
  const config = emailDeliveryConfig();
  // 계정 메일을 실제로 켜도 시험용 계약 메일은 나가지 않는다. 실제 발송은 따로 승인받아 연다(PRD 5.8).
  if (config.mode !== "mock") throw new Error("CONTRACT_EMAIL_NOT_ALLOWED");
  const link = new URL(
    input.link
      ? externalLinkPath(input.link)
      : `/econtract/received/${input.batch ? "batch/" : ""}${encodeURIComponent(input.id)}`,
    config.appOrigin,
  ).href;
  const company = input.company.replace(/\p{Cc}/gu, " ").trim();
  const done = input.kind === "completed";
  const subject = `[${company}] ${done ? "계약이 완료됐습니다" : "서명할 계약이 있습니다"} (시험용)`;
  const file = typeof input.file === "object" ? input.file : null;
  const attached = !done
    ? ""
    : file
      ? " 서명본 PDF를 첨부했습니다. 개인정보와 계약 내용이 들어 있으니 안전하게 보관하세요."
      : input.file === "too_large"
        ? " 파일이 커서 첨부하지 못했습니다. 링크에서 꼭 내려받아 보관하세요."
        : "";
  const lead = input.link
    ? done
      ? "두 사람이 모두 서명했습니다. 아래 링크에서 본인 확인을 하면 30일 동안 완료된 계약서를 내려받을 수 있습니다."
      : "서명할 차례입니다. 회원가입 없이 아래 링크에서 본인 확인을 하고 계약서를 확인하세요. 이 링크를 다른 사람에게 전달하지 마세요."
    : done
      ? input.solo
        ? "서명이 완료됐습니다. 로그인해 완료된 문서를 확인하고 내려받으세요."
        : "두 사람이 모두 서명했습니다. 로그인해 완료된 계약서를 확인하고 내려받으세요."
      : input.batch
        ? "여러 명의 계약이 한 번에 요청됐습니다. 로그인해 전원의 내용을 확인하고 서명하세요."
        : "서명할 차례입니다. 로그인해 계약서를 확인하고 서명하거나 거절하세요.";
  const note =
    "시험용 안내이며 법적 효력이 없습니다. 요청한 기억이 없으면 계약을 보낸 회사에 확인하세요.";
  const text = `${company}\n\n${lead}${attached}\n${link}\n\n${note}`;
  const html = `<!doctype html><html lang="ko"><body><main><h1>${escapeHtml(company)}</h1><p>${lead}${attached}</p><p><a href="${escapeHtml(link)}">계약서 열기</a></p><p>${note}</p></main></body></html>`;
  return {
    to,
    subject,
    text,
    html,
    ...(file && { attachments: [{ ...file, type: "application/pdf" as const }] }),
  };
}

export const careerConfirmPath = (slug: string, token: string) =>
  `/careers/${encodeURIComponent(slug)}/confirm#token=${token}`;

// 지원서 확인 링크(PRD 5.2 B3). 제목과 본문에 지원자 이름과 지원 내용을 넣지 않는다.
export function applicationConfirmEmail(
  to: string,
  input: { company: string; title: string; path: string; days: number },
): TransactionalEmail {
  const config = emailDeliveryConfig();
  // 계정 메일을 실제로 켜도 시험용 채용 메일은 나가지 않는다.
  if (config.mode !== "mock") throw new Error("CAREER_EMAIL_NOT_ALLOWED");
  const link = new URL(input.path, config.appOrigin).href;
  const [company, title] = [input.company, input.title].map((v) =>
    v.replace(/\p{Cc}/gu, " ").trim(),
  );
  const subject = `[${company}] 지원서를 접수했습니다 (시험용)`;
  const lead = `"${title}" 공고의 지원서를 접수했습니다. 채용 안내를 이 주소로 받을 수 있게, 아래 링크를 열어 확인 단추를 눌러 주세요. 링크는 ${input.days}일 동안 쓸 수 있습니다.`;
  const note =
    "시험용 안내입니다. 확인하지 않아도 접수는 그대로입니다. 지원한 적이 없으면 링크를 열지 말고 회사에 알려 주세요.";
  return {
    to,
    subject,
    text: `${company}\n\n${lead}\n${link}\n\n${note}`,
    html: `<!doctype html><html lang="ko"><body><main><h1>${escapeHtml(company)}</h1><p>${escapeHtml(lead)}</p><p><a href="${escapeHtml(link)}">이메일 확인하기</a></p><p>${note}</p></main></body></html>`,
  };
}

// 지원자 안내(PRD 5.2 T1~T3). 제목과 글은 HR이 보내기 전에 확인한 그대로 나간다. 링크와 첨부는 넣지 않는다.
export function applicantNoticeEmail(
  to: string,
  input: { company: string; subject: string; body: string },
): TransactionalEmail {
  const config = emailDeliveryConfig();
  // 계정 메일을 실제로 켜도 시험용 채용 메일은 나가지 않는다.
  if (config.mode !== "mock") throw new Error("CAREER_EMAIL_NOT_ALLOWED");
  const [company, title] = [input.company, input.subject].map((v) =>
    v.replace(/\p{Cc}/gu, " ").trim(),
  );
  const note = "시험용 안내입니다.";
  return {
    to,
    subject: `[${company}] ${title} (시험용)`,
    text: `${input.body}\n\n${note}`,
    html: `<!doctype html><html lang="ko"><body><main><p>${escapeHtml(input.body).replace(/\n/g, "<br>")}</p><p>${note}</p></main></body></html>`,
  };
}

// 면접 시간 고르기(PRD 5.2 T4). 시간과 장소는 메일에 적지 않고 링크에서 보인다.
export function interviewTimesEmail(
  to: string,
  input: {
    company: string;
    title: string;
    round: string;
    name: string;
    message: string;
    replyBy: string;
    // 앞서 정한 시간이 있었으면 취소되었다고 함께 알린다.
    previous: string | null;
    path: string;
  },
): TransactionalEmail {
  const config = emailDeliveryConfig();
  // 계정 메일을 실제로 켜도 시험용 채용 메일은 나가지 않는다.
  if (config.mode !== "mock") throw new Error("CAREER_EMAIL_NOT_ALLOWED");
  const link = new URL(input.path, config.appOrigin).href;
  const [company, title, round] = [input.company, input.title, input.round].map((v) =>
    v.replace(/\p{Cc}/gu, " ").trim(),
  );
  const before = input.previous
    ? `앞서 정한 면접 시간(${input.previous})은 취소되었습니다. 새 시간을 다시 골라 주세요. `
    : "";
  const lead = `${input.name} 님, 안녕하세요. ${before} "${title}" 공고의 ${round} 시간을 골라 주세요. ${input.replyBy}까지 고를 수 있고, 같은 시간은 먼저 고른 분이 정해집니다.`;
  const note = "시험용 안내입니다. 링크는 본인만 쓰고 다른 사람에게 보내지 마세요.";
  const more = input.message ? `\n\n${input.message}` : "";
  return {
    to,
    subject: `[${company}] ${round} 시간을 골라 주세요 (시험용)`,
    text: `${company}\n\n${lead}${more}\n\n${link}\n\n${note}`,
    html: `<!doctype html><html lang="ko"><body><main><h1>${escapeHtml(company)}</h1><p>${escapeHtml(lead + more).replace(/\n/g, "<br>")}</p><p><a href="${escapeHtml(link)}">면접 시간 고르기</a></p><p>${note}</p></main></body></html>`,
  };
}

// 일정 파일(iCalendar, RFC 5545). 한 줄은 75바이트까지라 글자가 잘리지 않게 나눈다.
export function interviewIcs(input: {
  id: string;
  title: string;
  place: string;
  start: Date;
  minutes: number;
  now?: Date;
}) {
  const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const quote = (v: string) =>
    v
      .replace(/[\\;,]/g, (c) => `\\${c}`)
      .replace(/\r?\n/g, "\\n")
      .replace(/\p{Cc}/gu, " ");
  const fold = (line: string) => {
    const out: string[] = [];
    let now = "";
    for (const ch of line) {
      if (Buffer.byteLength(now + ch) > 73) {
        out.push(now);
        now = "";
      }
      now += ch;
    }
    return [...out, now].join("\r\n ");
  };
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//HR PLEXUS//ATS//KO",
    "BEGIN:VEVENT",
    `UID:${input.id}@hr-plexus`,
    // 같은 면접의 시간이 바뀌면 캘린더가 앞 일정을 새 일정으로 바꿀 수 있게 번호를 올린다.
    `SEQUENCE:${Math.floor((input.now ?? new Date()).getTime() / 1000)}`,
    `DTSTAMP:${stamp(input.now ?? new Date())}`,
    `DTSTART:${stamp(input.start)}`,
    `DTEND:${stamp(new Date(input.start.getTime() + input.minutes * 60_000))}`,
    `SUMMARY:${quote(input.title)}`,
    `LOCATION:${quote(input.place)}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}

export function interviewBookedEmail(
  to: string,
  input: {
    id: string;
    name: string;
    company: string;
    title: string;
    round: string;
    place: string;
    when: string;
    start: Date;
    minutes: number;
    path: string;
  },
): TransactionalEmail {
  const config = emailDeliveryConfig();
  if (config.mode !== "mock") throw new Error("CAREER_EMAIL_NOT_ALLOWED");
  const link = new URL(input.path, config.appOrigin).href;
  const [company, title, round] = [input.company, input.title, input.round].map((v) =>
    v.replace(/\p{Cc}/gu, " ").trim(),
  );
  const lead = `${input.name} 님, "${title}" 공고의 ${round} 시간이 정해졌습니다.`;
  const facts = [`시간: ${input.when}`, `장소: ${input.place}`];
  const note =
    "시험용 안내입니다. 시간을 바꿔야 하면 아래 링크에서 부탁해 주세요. 붙인 파일을 열면 내 캘린더에 넣을 수 있습니다.";
  return {
    to,
    subject: `[${company}] ${round} 시간이 정해졌습니다 (시험용)`,
    text: `${company}\n\n${lead}\n${facts.join("\n")}\n\n${note}\n${link}`,
    html: `<!doctype html><html lang="ko"><body><main><h1>${escapeHtml(company)}</h1><p>${escapeHtml(lead)}</p><p>${facts.map(escapeHtml).join("<br>")}</p><p>${note}</p><p><a href="${escapeHtml(link)}">면접 시간 보기</a></p></main></body></html>`,
    attachments: [
      {
        name: "interview.ics",
        type: "text/calendar",
        content: Buffer.from(
          interviewIcs({
            id: input.id,
            title: `${company} ${round}`,
            place: input.place,
            start: input.start,
            minutes: input.minutes,
          }),
        ),
      },
    ],
  };
}
