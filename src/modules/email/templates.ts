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
