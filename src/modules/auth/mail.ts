import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { type EmailSender, sendEmail } from "@/modules/email/sender";
import { accountLinkEmail } from "@/modules/email/templates";
import { recordAudit } from "./audit";
import { withContext } from "./context";
import { type EmailTokenPurpose, issueEmailToken } from "./email-tokens";
import { AuthError } from "./errors";

export async function sendAccountLink(
  db: Db,
  input: { tenantId: string; userId: string; purpose: EmailTokenPurpose },
  sender: EmailSender = sendEmail,
  opts: { now?: Date } = {},
) {
  const issued = await withContext(
    db,
    input.tenantId,
    { kind: "system" },
    async (tx) => {
      const issued = await issueEmailToken(tx, input.userId, input.purpose, opts.now);
      await recordAudit(tx, {
        action: input.purpose === "invite" ? "account.invite.send" : "password.reset.request",
        targetType: "user",
        targetId: input.userId,
      });
      return issued;
    },
    opts,
  );
  const message = accountLinkEmail(issued.email, issued.token, input.purpose);
  const delivery = await sender(message);
  return { delivery, email: issued.email };
}

export async function dispatchAccountLink(
  input: { email: string; token: string; purpose: EmailTokenPurpose },
  sender: EmailSender = sendEmail,
) {
  return sender(accountLinkEmail(input.email, input.token, input.purpose));
}

// Public request path deliberately returns no account-existence information.
export async function requestPasswordReset(
  db: Db,
  emailInput: string,
  sender: EmailSender = sendEmail,
  opts: { now?: Date } = {},
) {
  const email = emailInput.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
  const found = await db.execute(sql`select * from auth_find_user(${email})`);
  const user = found.rows[0] as { user_id: string; tenant_id: string } | undefined;
  if (!user) return;
  try {
    await sendAccountLink(
      db,
      { tenantId: user.tenant_id, userId: user.user_id, purpose: "reset" },
      sender,
      opts,
    );
  } catch (error) {
    // The caller keeps the public response uniform. Don't log email, token, or provider payload.
    if (!(error instanceof AuthError && error.code === "EMAIL_RATE_LIMIT")) {
      console.error("비밀번호 재설정 메일 처리에 실패했습니다.");
    }
  }
}
