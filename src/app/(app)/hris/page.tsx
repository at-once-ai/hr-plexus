import Link from "next/link";
import { recordCards } from "@/modules/hris";
import { cardView, UNAVAILABLE } from "./view";

export default async function CardsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const page = Number((await searchParams).page ?? 1);
  const data = await cardView((tx) => recordCards.list(tx, page));
  if (!data) return <p className="alert">{UNAVAILABLE} 본인 카드는 ‘내 카드’에서 확인하세요.</p>;
  return (
    <section className="panel">
      <h2>담당 인사기록카드</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>사번</th>
              <th>이름</th>
              <th>소속</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.id}>
                <td>{row.empNo}</td>
                <td>
                  <Link href={`/hris/cards/${row.id}`}>{row.name}</Link>
                </td>
                <td>{row.org}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!data.rows.length && <p>담당 카드가 없습니다.</p>}
      <nav aria-label="목록 페이지">
        {page > 1 && <Link href={`?page=${page - 1}`}>이전</Link>}{" "}
        {data.more && <Link href={`?page=${page + 1}`}>다음</Link>}
      </nav>
    </section>
  );
}
