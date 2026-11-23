import { listDeliveries } from "@/modules/events";
import { redeliverAction } from "../actions";
import { adminView, NOT_ADMIN } from "../admin";
import { ActionForm } from "../forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "이벤트 전달 · HR 플랫폼" };

const labels: Record<string, string> = {
  pending: "전달 대기",
  failed: "전달 실패",
  done: "전달 완료",
  stopped: "구독 종료로 중단",
};

export default async function DeliveriesPage() {
  const rows = await adminView((tx) => listDeliveries(tx));
  return (
    <main className="page wide">
      <h1>이벤트 전달</h1>
      {rows === null ? (
        <p>{NOT_ADMIN}</p>
      ) : rows.length === 0 ? (
        <p>전달 내역이 없습니다.</p>
      ) : (
        <div className="table-wrap">
          <table className="nowrap">
            <thead>
              <tr>
                <th>효력일</th>
                <th>받는 모듈</th>
                <th>상태</th>
                <th>시도 횟수</th>
                <th>재전송</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.deliveryId}>
                  <td>{r.effectiveDate}</td>
                  <td>{r.subscriber}</td>
                  <td>{labels[r.status]}</td>
                  <td>{r.attempts}</td>
                  <td>
                    {(r.status === "failed" || (r.status === "pending" && r.attempts > 0)) && (
                      <ActionForm action={redeliverAction} submit="다시 보내기" variant="secondary">
                        <input type="hidden" name="deliveryId" value={r.deliveryId} />
                      </ActionForm>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
