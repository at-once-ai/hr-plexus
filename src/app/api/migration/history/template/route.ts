import { historyTemplate } from "@/modules/migration";
import { asUser } from "../../shared";

export const dynamic = "force-dynamic";

export async function GET() {
  return asUser(async (tx) => {
    const file = await historyTemplate(tx);
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("과거이력이관_템플릿.xlsx")}`,
      },
    });
  });
}
