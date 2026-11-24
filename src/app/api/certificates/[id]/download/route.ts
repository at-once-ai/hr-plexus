import { certificateService } from "@/modules/hris/certificates";
import { certificateUser, PRIVATE_HEADERS } from "../../shared";

export const dynamic = "force-dynamic";
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return certificateUser(async (tx) => {
    const result = await certificateService.download(tx, id);
    return new Response(Uint8Array.from(result.pdf).buffer, {
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${result.kind}-${result.id}.pdf"`,
      },
    });
  });
}
