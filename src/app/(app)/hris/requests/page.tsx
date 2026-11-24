import Link from "next/link";
import { recordCards, SECTIONS, sectionOf } from "@/modules/hris";
import { REQUEST_LABELS } from "../labels";
import { cardView, UNAVAILABLE } from "../view";

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const page = Number((await searchParams).page ?? 1);
  const data = await cardView((tx) => recordCards.requests(tx, page));
  if (!data) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <section className="panel">
      <h2>변경 요청 · 대기 {data.pending}건</h2>
      <p>현재 권한 범위의 요청만 표시합니다.</p>
      <ul>
        {data.rows.map((row) => (
          <li key={row.id}>
            <Link href={`/hris/requests/${row.id}`}>
              {SECTIONS[sectionOf(row.section)].label} · {REQUEST_LABELS[row.status]} ·{" "}
              {row.createdAt.toISOString()}
            </Link>
          </li>
        ))}
      </ul>
      {!data.rows.length && <p>요청이 없습니다.</p>}
      {page > 1 && <Link href={`?page=${page - 1}`}>이전</Link>}{" "}
      {data.more && <Link href={`?page=${page + 1}`}>다음</Link>}
    </section>
  );
}
