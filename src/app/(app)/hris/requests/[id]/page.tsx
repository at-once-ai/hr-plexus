import Link from "next/link";
import { recordCards, SECTIONS } from "@/modules/hris";
import { ActionForm } from "../../../settings/forms";
import { cardAction } from "../../actions";
import { REQUEST_LABELS } from "../../labels";
import { cardView, UNAVAILABLE } from "../../view";

export default async function RequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ reveal?: string }>;
}) {
  const { id } = await params;
  const reveal = (await searchParams).reveal === "yes";
  const row = await cardView((tx) => recordCards.requestDetail(tx, id, reveal));
  if (!row) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <section className="panel">
      <h2>{SECTIONS[row.section].label} 변경 요청</h2>
      <p>
        상태: {REQUEST_LABELS[row.status]} · 원본 버전 {row.baseVersion}
      </p>
      <Link href={`/hris/cards/${row.employeeId}`}>현재 카드</Link>
      {" · "}
      <Link href={reveal ? `/hris/requests/${id}` : "?reveal=yes"}>
        {reveal ? "마스킹으로 돌아가기" : "전체 보기"}
      </Link>
      {row.rows.map((r) => (
        <dl key={r.id}>
          {Object.entries(SECTIONS[row.section].fields)
            .filter(([f]) => r[f])
            .map(([f, label]) => (
              <div key={f}>
                <dt>{label}</dt>
                <dd>{r[f]}</dd>
              </div>
            ))}
        </dl>
      ))}
      <p>요청 사유: {row.reason}</p>
      {row.decision && <p>반려 사유: {row.decision}</p>}
      {row.canReview && (
        <>
          <ActionForm action={cardAction} submit="승인" confirm="전체 요청 내용을 확인했습니다.">
            <input type="hidden" name="action" value="approved" />
            <input type="hidden" name="id" value={id} />
          </ActionForm>
          <ActionForm action={cardAction} submit="반려" variant="danger">
            <input type="hidden" name="action" value="rejected" />
            <input type="hidden" name="id" value={id} />
            <label>
              반려 사유
              <textarea name="reason" required maxLength={2000} />
            </label>
          </ActionForm>
        </>
      )}
      {row.canCancel && (
        <ActionForm action={cardAction} submit="요청 취소" variant="secondary">
          <input type="hidden" name="action" value="cancelled" />
          <input type="hidden" name="id" value={id} />
        </ActionForm>
      )}
    </section>
  );
}
