import { expect, test, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("@aws-sdk/client-sesv2", () => ({
  SESv2Client: class {
    send = send;
  },
  SendEmailCommand: class {
    constructor(readonly input: unknown) {}
  },
}));

import { sendEmail } from "./sender";

test("첨부 파일을 SES 형식으로 넘기고, 없으면 넣지 않는다", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("EMAIL_DELIVERY_MODE", "ses");
  vi.stubEnv("EMAIL_FROM", "hr@synthetic.test");
  vi.stubEnv("APP_ORIGIN", "https://synthetic.test");
  const message = { to: "a@synthetic.test", subject: "합성", text: "합성", html: "<p>합성</p>" };
  const content = new Uint8Array([1, 2]);
  await sendEmail({
    ...message,
    attachments: [{ name: "a.pdf", type: "application/pdf", content }],
  });
  await sendEmail(message);
  vi.unstubAllEnvs();
  const files = send.mock.calls.map(([command]) => command.input.Content.Simple.Attachments);
  expect(files).toEqual([
    [{ FileName: "a.pdf", ContentType: "application/pdf", RawContent: content }],
    undefined,
  ]);
});
