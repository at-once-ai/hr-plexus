export type MailResult = "pending" | "mocked" | "sent" | "failed";
export const MAIL_RESULTS: Record<MailResult, string> = {
  pending: "결과 확인 안 됨",
  mocked: "시험용 처리(실제 발송 안 함)",
  sent: "발송 접수",
  failed: "실패",
};
