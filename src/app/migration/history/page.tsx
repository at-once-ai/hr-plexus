import { getDb } from "@/db/client";
import { hasPermission, withSession } from "@/modules/auth";
import { CONSENT_TEXT, historyStatus } from "@/modules/migration";
import { requireSession } from "../../session";
import { HistoryForm } from "./history-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "과거 이력 이관 · HR 플랫폼" };

// 과거 이력 이관 화면(PRD 14.4-12, 0-5b). 전사 범위 HR 담당자가 기준일 전날까지의 이력을 올린다.
export default async function HistoryPage() {
  const session = await requireSession();
  const state = await withSession(getDb(), session, async (tx) =>
    (await hasPermission(tx, "hr.all")) ? historyStatus(tx) : null,
  );
  return (
    <main className="card wide">
      <p className="muted">
        <a href="/">← 처음으로</a> · <a href="/migration/guide">이관 가이드</a> ·{" "}
        <a href="/migration/result">이관 결과 확인</a>
      </p>
      <h1>과거 이력 이관</h1>
      {!state && <p>전사 범위 HR 담당자만 과거 이력을 올릴 수 있습니다.</p>}
      {state && !state.baseDate && (
        <p className="notice" role="status">
          표준 데이터 이관을 마친 고객사만 과거 이력을 올릴 수 있습니다.
        </p>
      )}
      {state?.baseDate && (
        <HistoryForm baseDate={state.baseDate} history={state.history} consentText={CONSENT_TEXT} />
      )}
    </main>
  );
}
