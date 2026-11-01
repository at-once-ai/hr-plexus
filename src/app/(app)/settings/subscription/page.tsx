import { todayOf } from "@/modules/auth";
import { creditMonthlyTotals, listCreditUsages, subscriptionStatus } from "@/modules/subscription";
import { formatAt, loadShell } from "../../shell";
import { adminView, NOT_ADMIN } from "../admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "구독·크레딧 · HR 플랫폼" };

// 구독·크레딧 조회(1-1 D11, PRD 14.4-14). 보기만 하고 변경은 운영사가 한다.
export default async function SubscriptionPage() {
  const { timezone } = await loadShell();
  const data = await adminView(async (tx) => {
    const status = await subscriptionStatus(tx);
    const month = (await todayOf(tx)).slice(0, 7);
    const totals = await creditMonthlyTotals(tx);
    const usages = await listCreditUsages(tx, { month });
    return { status, month, totals, usages };
  });
  if (!data) {
    return (
      <main className="page">
        <h1>구독·크레딧</h1>
        <p>{NOT_ADMIN}</p>
      </main>
    );
  }
  const thisMonth = data.totals
    .filter((t) => t.month === data.month)
    .reduce((sum, t) => sum + t.total, 0);
  return (
    <main className="page wide">
      <h1>구독·크레딧</h1>
      <p className="muted">구독 변경은 계약에 따라 운영사가 합니다. 문의는 운영사에 해 주세요.</p>

      <h2>구독 현황 ({data.status.date})</h2>
      <p className="muted">항상 포함: {data.status.alwaysIncluded.join(", ")}</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">모듈</th>
              <th scope="col">오늘</th>
              <th scope="col">기간</th>
            </tr>
          </thead>
          <tbody>
            {data.status.modules.map((m) => (
              <tr key={m.module}>
                <td>{m.label}</td>
                <td>
                  {m.subscribed ? (
                    <span className="badge success">구독 중</span>
                  ) : (
                    <span className="badge">구독 안 함</span>
                  )}
                </td>
                <td>
                  {m.periods.length === 0 ? (
                    <span className="muted">없음</span>
                  ) : (
                    m.periods.map((p) => (
                      <div key={p.id}>
                        {p.startDate} ~ {p.endDate ?? "해지할 때까지"}
                      </div>
                    ))
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>AI 크레딧</h2>
      <p>
        이번 달({data.month}) 합계: <strong>{thisMonth.toLocaleString()}</strong>
      </p>
      {data.totals.length > 0 && (
        <div className="table-wrap">
          <table>
            <caption>월별·모듈별 합계(바로잡기 반영)</caption>
            <thead>
              <tr>
                <th scope="col">달</th>
                <th scope="col">모듈</th>
                <th scope="col">사용 건수</th>
                <th scope="col">사용</th>
                <th scope="col">바로잡기</th>
                <th scope="col">합계</th>
              </tr>
            </thead>
            <tbody>
              {data.totals.map((t) => (
                <tr key={`${t.month}-${t.module}`}>
                  <td>{t.month}</td>
                  <td>{t.label}</td>
                  <td>{t.count}</td>
                  <td>{t.used}</td>
                  <td>{t.corrected}</td>
                  <td>{t.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3>이번 달 건별 내역</h3>
      {data.usages.length === 0 ? (
        <p className="muted">이번 달 사용 기록이 없습니다.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">일시</th>
                <th scope="col">모듈</th>
                <th scope="col">기능</th>
                <th scope="col">크레딧</th>
                <th scope="col">사용한 사람·사유</th>
              </tr>
            </thead>
            <tbody>
              {data.usages.map((u) => (
                <tr key={u.id}>
                  <td className="nowrap">{formatAt(u.occurredAt, timezone).slice(0, 16)}</td>
                  <td>{u.label}</td>
                  <td>{u.feature}</td>
                  <td>{u.credits}</td>
                  <td>{u.kind === "use" ? (u.userEmail ?? "") : `바로잡기: ${u.reason}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
