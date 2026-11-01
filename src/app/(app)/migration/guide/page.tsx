import { readFile } from "node:fs/promises";
import path from "node:path";
import { requireSession } from "@/app/session";
import { getDb } from "@/db/client";
import { hasPermission, withSession } from "@/modules/auth";
import { Markdown } from "./markdown";

export const dynamic = "force-dynamic";
export const metadata = { title: "이관 가이드 · HR 플랫폼" };

// 이관 가이드 화면(PRD 14.4-12). 원본은 docs/migration-guide.md 하나로 두고 그대로 보여준다.
// 이관을 하는 시스템 관리자와 전사 범위 HR 담당자가 보고, 자기가 쓸 수 있는 이관 화면 링크만 보인다.
export default async function GuidePage() {
  const session = await requireSession();
  const can = await withSession(getDb(), session, async (tx) => ({
    admin: await hasPermission(tx, "admin"),
    hrAll: await hasPermission(tx, "hr.all"),
  }));
  const source =
    can.admin || can.hrAll
      ? await readFile(path.join(process.cwd(), "docs", "migration-guide.md"), "utf8")
      : null;
  return (
    <main className="card wide guide">
      <p className="muted">
        <a href="/">← 처음으로</a>
        {can.admin && (
          <>
            {" "}
            · <a href="/migration">데이터 이관</a>
          </>
        )}
        {can.hrAll && (
          <>
            {" "}
            · <a href="/migration/history">과거 이력 이관</a>
          </>
        )}
        {(can.admin || can.hrAll) && (
          <>
            {" "}
            · <a href="/migration/result">이관 결과 확인</a>
          </>
        )}
      </p>
      {source ? (
        <Markdown source={source} />
      ) : (
        <p>시스템 관리자와 전사 범위 HR 담당자만 이관 가이드를 볼 수 있습니다.</p>
      )}
    </main>
  );
}
