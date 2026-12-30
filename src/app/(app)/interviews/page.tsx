import Link from "next/link";
import { myInterviews } from "@/modules/ats";
import { loadAts } from "../ats/view";

export const dynamic = "force-dynamic";

// 배정된 면접관의 목록(PRD 5.2 R3). HR 권한이 없어도 배정된 지원자는 볼 수 있다.
export default async function InterviewsPage() {
  const result = await loadAts((tx) => myInterviews(tx));
  return (
    <main className="page wide">
      <header className="page-head">
        <h1>면접 평가</h1>
      </header>
      {!result.ok ? (
        <p className="alert">{result.message}</p>
      ) : (
        <section className="panel" aria-labelledby="mine-heading">
          <h2 id="mine-heading">배정된 지원자 {result.value.length}명</h2>
          {result.value.length === 0 ? (
            <p className="empty">지금 배정된 지원자가 없습니다.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>지원자</th>
                    <th>공고</th>
                    <th>면접</th>
                    <th>평가</th>
                  </tr>
                </thead>
                <tbody>
                  {result.value.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <Link href={`/interviews/${x.id}`} prefetch={false}>
                          {x.name}
                        </Link>
                      </td>
                      <td>{x.title}</td>
                      <td>{x.round}</td>
                      <td className="nowrap">
                        {x.submitted ? (
                          <span className="badge success">냄</span>
                        ) : (
                          <span className="badge warning">써야 함</span>
                        )}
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
