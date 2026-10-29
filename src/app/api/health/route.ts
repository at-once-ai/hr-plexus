import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { checkDb } from "@/db/health";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ app: "ok", db: await checkDb(getDb()) });
  } catch (error) {
    return NextResponse.json(
      { app: "ok", db: { ok: false, error: String(error) } },
      { status: 503 },
    );
  }
}
