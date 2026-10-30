import { NextResponse } from "next/server";
import { applyHistoryMigration } from "@/modules/migration";
import { asUser, withHistoryUpload } from "../../shared";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return withHistoryUpload(request, (upload) =>
    asUser(async (tx) => NextResponse.json({ result: await applyHistoryMigration(tx, upload) })),
  );
}
