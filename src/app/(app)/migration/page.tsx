import { requireSession } from "@/app/session";
import { getDb } from "@/db/client";
import { myRoles, withSession } from "@/modules/auth";
import { migrationStatus } from "@/modules/migration";
import { MigrationForm } from "./migration-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "데이터 이관 · HR 플랫폼" };

// 표준 데이터 이관 화면(PRD 14.4-12). 시스템 관리자가 비어 있는 고객사에 한 번 올린다.
export default async function MigrationPage() {
  const session = await requireSession();
  const state = await withSession(getDb(), session, async (tx) =>
    (await myRoles(tx)).includes("sysadmin") ? migrationStatus(tx) : null,
  );
  return (
    <main className="card wide">
      <p className="muted">
        <a href="/">← 처음으로</a> · <a href="/migration/guide">이관 가이드</a> ·{" "}
        <a href="/migration/result">이관 결과 확인</a>
      </p>
      <h1>데이터 이관</h1>
      {!state && <p>시스템 관리자만 데이터 이관을 할 수 있습니다.</p>}
      {state?.baseDate && (
        <p className="notice" role="status">
          데이터 이관을 마쳤습니다(이관 기준일 {state.baseDate}). 표준 이관은 한 번만 할 수
          있습니다. 반영한 내용은 <a href="/migration/result">이관 결과 확인</a>에서 볼 수 있습니다.
        </p>
      )}
      {state && !state.canMigrate && (
        <p>
          <a href="/api/migration/template">템플릿 내려받기</a>{" "}
          <span className="muted">(양식 확인용. 업로드는 처음 한 번만 할 수 있습니다)</span>
        </p>
      )}
      {state && !state.baseDate && !state.canMigrate && (
        <p className="notice" role="status">
          이미 사원이나 조직이 있는 고객사라 표준 이관을 할 수 없습니다.
        </p>
      )}
      {state?.canMigrate && <MigrationForm today={state.today} />}
    </main>
  );
}
