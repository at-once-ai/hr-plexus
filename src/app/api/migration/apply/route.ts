import { NextResponse } from "next/server";
import { applyMigration } from "@/modules/migration";
import { asUser, readUpload } from "../shared";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const upload = await readUpload(request);
  if (!upload) return NextResponse.json({ error: "파일을 고르세요." }, { status: 400 });
  return asUser(async (tx) => NextResponse.json({ result: await applyMigration(tx, upload) }));
}
