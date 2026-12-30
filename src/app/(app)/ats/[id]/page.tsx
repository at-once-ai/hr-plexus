import Link from "next/link";
import { viewPosting } from "@/modules/ats";
import { POSTING_STATUS } from "@/modules/ats/client";
import { PostingBody } from "../../../posting-body";
import { formatAt, loadShell } from "../../shell";
import { DeleteDraftForm, StepForm } from "../forms";
import { loadAts } from "../view";

const DONE: Record<string, string> = {
  saved: "공고를 저장했습니다.",
  unlinked:
    "공고를 저장했습니다. 조직이나 직무가 결원과 다르거나 결원이 그사이 바뀌어 정원 계획과는 잇지 않았습니다.",
  publish: "공고를 게시했습니다.",
  close: "접수를 마감했습니다.",
  end: "공고를 종료했습니다.",
};
const KINDS = { publish: "게시", edit: "수정", close: "마감", end: "종료" } as const;

export default async function PostingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { id } = await params;
  const { done } = await searchParams;
  const result = await loadAts((tx) => viewPosting(tx, id));
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const p = result.value;
  const { timezone } = await loadShell();
  const c = p.content;
  const target = { id: p.id, version: p.version };
  const step = { draft: "publish", published: "close", closed: "end", ended: null } as const;
  const next = step[p.status];
  return (
    <>
      <p>
        <Link href="/ats">← 공고 목록</Link>
      </p>
      {done && Object.hasOwn(DONE, done) ? (
        <p className="alert success" role="status">
          {DONE[done]}
        </p>
      ) : null}

      <section className="panel" aria-labelledby="posting-heading">
        <h2 id="posting-heading">
          {c.title}{" "}
          <span className={POSTING_STATUS[p.status].badge}>{POSTING_STATUS[p.status].label}</span>
        </h2>
        <p className="muted">
          {p.orgName} · {p.jobName ?? "직무 없음"}
        </p>
        {p.status === "published" ? (
          <p className="alert info">
            {p.career.open ? (
              <>
                {p.overdue ? "채용 페이지에서 내려갔습니다. " : "채용 페이지에 보입니다. "}
                <a href={`/careers/${p.career.slug}`} target="_blank" rel="noreferrer">
                  채용 페이지 열기(새 창)
                </a>
              </>
            ) : (
              <>
                채용 페이지가 닫혀 있어 외부에는 보이지 않습니다.{" "}
                {p.career.available ? (
                  <Link href="/ats/settings">채용 설정에서 열기</Link>
                ) : (
                  "이 환경에서는 아직 열 수 없습니다."
                )}
              </>
            )}
          </p>
        ) : null}
        {p.overdue ? (
          <p className="alert warning">
            접수 마감일이 지났습니다. 접수를 마감하거나 날짜를 고쳐 주세요.
          </p>
        ) : null}
        {p.status === "draft" ? null : (
          <>
            <p>
              접수한 지원자 <strong>{p.received}명</strong>
              {p.received > 0 ? ` (읽지 않음 ${p.unread}명)` : ""}
            </p>
            {p.canWrite && p.received > 0 ? (
              <p>
                <Link className="btn" href={`/ats/${p.id}/applicants`} prefetch={false}>
                  지원자 보기
                </Link>
              </p>
            ) : null}
          </>
        )}
        {p.canWrite && p.status !== "ended" ? (
          <p>
            <Link href={`/ats/${p.id}/interview`} prefetch={false}>
              면접 이름·평가 항목 정하기, 면접관 배정
            </Link>
          </p>
        ) : null}
        {p.canWrite && (p.status === "draft" || p.status === "published") ? (
          <p>
            <Link className="btn secondary" href={`/ats/${p.id}/edit`}>
              공고 고치기
            </Link>
          </p>
        ) : null}
      </section>

      {p.status === "draft" || p.status === "published" ? (
        <section className="panel" aria-labelledby="wording-heading">
          <h2 id="wording-heading">다시 볼 표현</h2>
          {p.wording.length === 0 ? (
            <p>정해진 규칙에 걸린 표현이 없습니다.</p>
          ) : (
            <ul className="summary">
              {p.wording.map((w) => (
                <li key={w.key}>
                  <span className="badge warning">{w.label}</span>{" "}
                  {w.found.map((f) => `"${f}"`).join(", ")}
                  <div className="muted">{w.why}</div>
                </li>
              ))}
            </ul>
          )}
          <p className="field-help">
            자주 문제가 되는 낱말만 찾습니다. 법 위반인지 판정하지 않으며, 걸린 표현이 없어도 직접
            확인해 주세요.
          </p>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="preview-heading">
        <h2 id="preview-heading">지원자에게 보일 내용</h2>
        <PostingBody content={c} retentionDays={p.retentionDays} />
        <p className="field-help">보관 안내 문구는 시험용이며 출시 전에 법무 확인을 받습니다.</p>
      </section>

      {p.canWrite && next ? (
        <section className="panel" aria-labelledby="step-heading">
          <h2 id="step-heading">다음 단계</h2>
          {next === "publish" && p.missing.length > 0 ? (
            <p className="alert warning">게시하려면 {p.missing.join(", ")}을(를) 채워 주세요.</p>
          ) : next === "end" && p.received > 0 ? (
            <p className="alert warning">
              접수한 지원자가 있어 종료할 수 없습니다. 결과를 알리는 기능을 만든 뒤 모두에게 알리고
              종료합니다.
            </p>
          ) : (
            <StepForm key={next} {...target} step={next} retentionDays={p.retentionDays} />
          )}
          {p.status === "draft" ? <DeleteDraftForm {...target} /> : null}
        </section>
      ) : null}

      {p.history.length > 0 ? (
        <section className="panel" aria-labelledby="history-heading">
          <h2 id="history-heading">변경 이력</h2>
          <ul className="summary">
            {p.history.map((h) => (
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
      ) : null}
    </>
  );
}
