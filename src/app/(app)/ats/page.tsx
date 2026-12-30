import Link from "next/link";
import { listPostings } from "@/modules/ats";
import { POSTING_STATUS, STAGES } from "@/modules/ats/client";
import { formatAt, loadShell } from "../shell";
import { loadAts } from "./view";

export default async function PostingsPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string }>;
}) {
  const { done } = await searchParams;
  const result = await loadAts((tx) => listPostings(tx));
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const view = result.value;
  const { timezone } = await loadShell();
  return (
    <>
      {done === "deleted" ? (
        <p className="alert success" role="status">
          작성 중인 공고를 지웠습니다.
        </p>
      ) : null}
      <section className="panel" aria-labelledby="postings-heading">
        <div className="workspace-section-head">
          <h2 id="postings-heading">채용 공고</h2>
          <div className="workspace-actions">
            {view.career.open ? (
              <a
                className="btn secondary"
                href={`/careers/${view.career.slug}`}
                target="_blank"
                rel="noreferrer"
              >
                채용 페이지 열기(새 창)
              </a>
            ) : null}
            {view.canWrite ? (
              <Link className="btn" href="/ats/new">
                새 공고 만들기
              </Link>
            ) : null}
          </div>
        </div>
        {view.postings.length === 0 ? (
          <p className="empty">
            아직 공고가 없습니다.
            {view.canWrite ? " 새로 만들거나 아래 결원에서 시작할 수 있습니다." : ""}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>공고</th>
                  <th>상태</th>
                  <th>조직</th>
                  <th>직무</th>
                  <th>모집</th>
                  <th>게시일</th>
                  <th>접수 마감</th>
                  <th>지원자</th>
                </tr>
              </thead>
              <tbody>
                {view.postings.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link
                        href={
                          p.canReview && (p.status === "published" || p.status === "closed")
                            ? `/ats/${p.id}/applicants`
                            : `/ats/${p.id}`
                        }
                        prefetch={false}
                      >
                        {p.title}
                      </Link>
                    </td>
                    <td className="nowrap">
                      <span className={POSTING_STATUS[p.status].badge}>
                        {POSTING_STATUS[p.status].label}
                      </span>
                    </td>
                    <td>{p.orgName}</td>
                    <td>{p.jobName ?? "-"}</td>
                    <td className="nowrap">{p.headcount}명</td>
                    <td className="nowrap">
                      {p.publishedAt ? formatAt(p.publishedAt, timezone).slice(0, 10) : "-"}
                    </td>
                    <td className="nowrap">
                      {p.closesOn ?? "채용할 때까지"}
                      {p.overdue ? (
                        <div>
                          <span className="badge warning">마감일 지남</span>
                        </div>
                      ) : null}
                    </td>
                    <td className="nowrap">
                      {p.status === "draft" ? (
                        "-"
                      ) : p.canReview && p.received > 0 ? (
                        <Link
                          href={`/ats/${p.id}/applicants`}
                          prefetch={false}
                          aria-label={`${p.title} 지원자 ${p.received}명 보기`}
                        >
                          {p.received}명
                        </Link>
                      ) : (
                        `${p.received}명`
                      )}
                      {p.byStage.length > 0 ? (
                        <div className="muted">
                          {(Object.keys(STAGES) as (keyof typeof STAGES)[])
                            .flatMap((key) => {
                              const n = p.byStage.find((s) => s.stage === key)?.n;
                              return n ? [`${STAGES[key]} ${n}`] : [];
                            })
                            .join(" · ")}
                        </div>
                      ) : null}
                      {p.unread > 0 ? (
                        <div>
                          <span className="badge info">읽지 않음 {p.unread}</span>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {view.truncated ? <p className="muted">공고가 많아 300건까지만 보여 드립니다.</p> : null}
      </section>

      {view.vacancies.length > 0 ? (
        <section className="panel" aria-labelledby="vacancies-heading">
          <h2 id="vacancies-heading">채용이 필요한 결원</h2>
          <p className="muted">
            정원 계획에서 가져왔습니다. 공고를 만들면 조직, 직무, 인원과 게시된 직무기술서가 미리
            채워집니다.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>조직</th>
                  <th>직무</th>
                  <th>결원</th>
                  <th>계획 종료일</th>
                  <th>진행 중인 공고</th>
                  <th>만들기</th>
                </tr>
              </thead>
              <tbody>
                {view.vacancies.map((v) => (
                  <tr key={v.planId}>
                    <td>{v.orgName}</td>
                    <td>{v.jobName ?? "조직 전체"}</td>
                    <td className="nowrap">{v.vacancyCount}명</td>
                    <td className="nowrap">{v.endDate}</td>
                    <td className="nowrap">{v.postings > 0 ? `${v.postings}건` : "없음"}</td>
                    <td className="nowrap">
                      <Link
                        href={`/ats/new?plan=${v.planId}`}
                        aria-label={`${v.orgName} ${v.jobName ?? "조직 전체"} 공고 만들기`}
                      >
                        공고 만들기
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.moreVacancies ? (
            <p className="muted">정원 계획이 많아 일부 결원은 빠져 있을 수 있습니다.</p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
