import { readFile } from "node:fs/promises";
import path from "node:path";
import { getDb } from "@/db/client";
import { hasPermission, withSession } from "@/modules/auth";
import { requireSession } from "../../session";
import { Markdown } from "./markdown";

export const dynamic = "force-dynamic";
export const metadata = { title: "이관 가이드 · HR 플랫폼" };

// 이관 가이드 화면(PRD 14.4-12). 원본은 docs/migration-guide.md 하나로 두고 그대로 보여준다.
// 이관을 하는 시스템 관리자와 전사 범위 HR 담당자가 본다.
export default async function GuidePage() {
  const session = await requireSession();
  const allowed = await withSession(
    getDb(),
    session,
    async (tx) => (await hasPermission(tx, "admin")) || (await hasPermission(tx, "hr.all")),
  );
  const source = allowed
    ? await readFile(path.join(process.cwd(), "docs", "migration-guide.md"), "utf8")
    : null;
  return (
    <main className="card wide guide">
      <p className="muted">
        <a href="/">← 처음으로</a> · <a href="/migration">데이터 이관</a> ·{" "}
        <a href="/migration/history">과거 이력 이관</a>
      </p>
      {source ? (
        <Markdown source={source} />
      ) : (
        <p>시스템 관리자와 전사 범위 HR 담당자만 이관 가이드를 볼 수 있습니다.</p>
      )}
    </main>
  );
}
