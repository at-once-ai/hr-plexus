import Link from "next/link";
import { keepsHours, myInterviews, myInterviewTimes } from "@/modules/ats";
import { loadAts } from "../ats/view";

export const dynamic = "force-dynamic";

// 배정된 면접관의 목록(PRD 5.2 R3). HR 권한이 없어도 배정된 지원자는 볼 수 있다.
const DONE: Record<string, string> = {
  replace: "다른 직원에게 넘겼습니다. 이 지원자의 지원서는 더 볼 수 없습니다.",
  leave: "이번 면접에서 빠졌습니다. 이 지원자의 지원서는 더 볼 수 없습니다.",
};

export default async function InterviewsPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string }>;
}) {
  const { done } = await searchParams;
  const result = await loadAts(async (tx) => ({
    list: await myInterviews(tx),
    times: await myInterviewTimes(tx),
    keeps: await keepsHours(tx),
  }));
  return (
    <main className="page wide">
      <header className="page-head">
        <h1>면접 평가</h1>
        {result.ok && result.value.keeps ? (
          <Link className="btn secondary" href="/interviews/hours">
            면접 가능한 시간 표시하기
          </Link>
        ) : null}
      </header>
      {done && Object.hasOwn(DONE, done) ? (
        <p className="alert success" role="status">
          {DONE[done]}
        </p>
      ) : null}
      {!result.ok ? (
        <p className="alert">{result.message}</p>
      ) : (
        <section className="panel" aria-labelledby="mine-heading">
          <h2 id="mine-heading">배정된 지원자 {result.value.list.length}명</h2>
          {result.value.list.length === 0 ? (
            <p className="empty">지금 배정된 지원자가 없습니다.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>지원자</th>
                    <th>공고</th>
                    <th>면접</th>
                    <th>시간과 장소</th>
                    <th>평가</th>
                  </tr>
                </thead>
                <tbody>
                  {result.value.list.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <Link href={`/interviews/${x.id}`} prefetch={false}>
                          {x.name}
                        </Link>
                      </td>
                      <td>{x.title}</td>
                      <td>{x.round}</td>
                      <td>
                        {result.value.times.get(x.id) ? (
                          <>
                            <span className="nowrap">{result.value.times.get(x.id)?.at}</span>
                            <div className="muted">{result.value.times.get(x.id)?.place}</div>
                          </>
                        ) : (
                          <span className="muted">정하지 않음</span>
                        )}
                      </td>
                      <td className="nowrap">
                        {x.submitted ? (
                          <span className="badge success">냄</span>
                        ) : (
                          <span className="badge warning">써야 함</span>
                        )}
                        {x.fresh && !x.submitted ? (
                          <>
                            {" "}
                            <span className="badge info">새 배정</span>
                          </>
                        ) : null}
                        {x.changed ? (
                          <>
                            {" "}
                            <span className="badge danger">항목 바뀜</span>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="field-help">
            배정이 끝나거나 지원자가 다음 단계로 가면 목록에서 사라집니다. 지원자 정보는 면접
            평가에만 쓰고 밖으로 옮기지 마세요.
          </p>
        </section>
      )}
    </main>
  );
}
