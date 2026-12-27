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

// 계약 안내. 링크만 넣고 이름·금액·계약 내용은 넣지 않는다(PRD 5.8 U6). 열려면 로그인해야 한다.
export function contractLinkEmail(
  to: string,
  // batch면 id는 묶음 번호이고 회사 서명자가 한 번에 서명하는 화면으로 연결한다.
  input: { id: string; kind: "turn" | "completed"; company: string; batch?: boolean },
): TransactionalEmail {
  const config = emailDeliveryConfig();
  // 계정 메일을 실제로 켜도 시험용 계약 메일은 나가지 않는다. 실제 발송은 따로 승인받아 연다(PRD 5.8).
  if (config.mode !== "mock") throw new Error("CONTRACT_EMAIL_NOT_ALLOWED");
  const link = new URL(
    `/econtract/received/${input.batch ? "batch/" : ""}${encodeURIComponent(input.id)}`,
    config.appOrigin,
  ).href;
  const company = input.company.replace(/\p{Cc}/gu, " ").trim();
  const done = input.kind === "completed";
  const subject = `[${company}] ${done ? "계약이 완료됐습니다" : "서명할 계약이 있습니다"} (시험용)`;
  const lead = done
    ? "두 사람이 모두 서명했습니다. 로그인해 완료된 계약서를 확인하고 내려받으세요."
    : input.batch
      ? "여러 명의 계약이 한 번에 요청됐습니다. 로그인해 전원의 내용을 확인하고 서명하세요."
      : "서명할 차례입니다. 로그인해 계약서를 확인하고 서명하거나 거절하세요.";
  const note =
    "시험용 안내이며 법적 효력이 없습니다. 요청한 기억이 없으면 회사 HR 담당자에게 확인하세요.";
  const text = `${company}\n\n${lead}\n${link}\n\n${note}`;
  const html = `<!doctype html><html lang="ko"><body><main><h1>${escapeHtml(company)}</h1><p>${lead}</p><p><a href="${escapeHtml(link)}">계약서 열기</a></p><p>${note}</p></main></body></html>`;
  return { to, subject, text, html };
}
