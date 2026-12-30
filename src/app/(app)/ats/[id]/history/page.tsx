import { postingHead, viewPosting } from "@/modules/ats";
import { formatAt, loadShell } from "../../../shell";
import { PostingHead } from "../../posting-head";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";

const KINDS = { publish: "게시", edit: "수정", close: "마감", end: "종료" } as const;

export default async function PostingHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadAts(async (tx) => ({
    head: await postingHead(tx, id),
    history: (await viewPosting(tx, id)).history,
  }));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, history } = result.value;
  const { timezone } = await loadShell();
  return (
    <>
      <PostingHead head={head} tab="history" />
      <section className="panel" aria-labelledby="history-heading">
        <h2 id="history-heading">변경 이력</h2>
        {history.length === 0 ? <p className="empty">아직 게시한 적이 없습니다.</p> : null}
        <ul className="summary">
          {history.map((h) => (
            <li key={h.version}>
              <strong>{KINDS[h.kind]}</strong> {formatAt(h.at, timezone)}
              {h.reason ? <div>이유: {h.reason}</div> : null}
              {h.changes.length > 0 ? (
                <details>
                  <summary>바뀐 내용: {h.changes.map((x) => x.label).join(", ")}</summary>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>항목</th>
                          <th>전</th>
                          <th>후</th>
                        </tr>
                      </thead>
                      <tbody>
                        {h.changes.map((x) => (
                          <tr key={x.label}>
                            <td className="nowrap">{x.label}</td>
                            <td className="helpdesk-text">{x.before}</td>
                            <td className="helpdesk-text">{x.after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
        <p className="field-help">처리한 사람은 시스템 관리자가 감사 로그에서 확인합니다.</p>
      </section>
    </>
  );
}
