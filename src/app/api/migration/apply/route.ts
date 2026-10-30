import { NextResponse } from "next/server";
import { applyMigration } from "@/modules/migration";
import { asUser, withUpload } from "../shared";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return withUpload(request, (upload) =>
    asUser(async (tx) => NextResponse.json({ result: await applyMigration(tx, upload) })),
  );
}
