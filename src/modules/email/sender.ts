import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { emailDeliveryConfig } from "@/config/env";

export type TransactionalEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: { name: string; type: "application/pdf" | "text/calendar"; content: Uint8Array }[];
};

export type EmailSender = (message: TransactionalEmail) => Promise<"sent" | "mocked">;

let client: SESv2Client | undefined;

export const sendEmail: EmailSender = async (message) => {
  const config = emailDeliveryConfig();
  if (config.mode === "disabled") {
    throw new Error("EMAIL_DELIVERY_DISABLED");
  }
  if (config.mode === "mock") {
    // Mock mode intentionally never logs or persists message content or links.
    return "mocked";
  }

  client ??= new SESv2Client({ region: config.region });
  await client.send(
    new SendEmailCommand({
      FromEmailAddress: config.from,
      Destination: { ToAddresses: [message.to] },
      Content: {
        Simple: {
          Subject: { Data: message.subject, Charset: "UTF-8" },
          Body: {
            Text: { Data: message.text, Charset: "UTF-8" },
            Html: { Data: message.html, Charset: "UTF-8" },
          },
          Attachments: message.attachments?.map(({ name, type, content }) => ({
            FileName: name,
            ContentType: type,
            RawContent: content,
          })),
        },
      },
    }),
  );
  return "sent";
};

export function clearEmailClientForTests() {
  client?.destroy();
  client = undefined;
}
