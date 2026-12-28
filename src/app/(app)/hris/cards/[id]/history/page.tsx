import Link from "next/link";
import { recordCards, SECTIONS, sectionOf } from "@/modules/hris";
import { cardView, UNAVAILABLE } from "../../../view";

export default async function CardHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ reveal?: string }>;
}) {
  const { id } = await params;
  const { reveal } = await searchParams;
  const rows = await cardView((tx) =>
    recordCards.history(tx, id, reveal ? sectionOf(reveal) : undefined),
  );
  if (!rows) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <section className="panel">
      <h2>변경 이력</h2>
      <Link href={`/hris/cards/${id}`}>현재 카드</Link>
      <p>
        <Link href="?reveal=basic">기본 인적사항 전체 보기</Link>
        {" · "}
        <Link href="?reveal=family">가족 전체 보기</Link>
        {" · "}
        <Link href="?reveal=bank">계좌 전체 보기</Link>
        {" · "}
        <Link href={`/hris/cards/${id}/history`}>마스킹</Link>
      </p>
      {rows.map((row) => (
        <article key={`${row.section}-${row.version}`}>
          <h3>
            {SECTIONS[row.section].label} · 버전 {row.version}
          </h3>
          <p>
            {row.at.toISOString()} · 처리자 {row.by ?? "시스템"}
          </p>
          <p>사유: {row.reason}</p>
          {(["before", "after"] as const).map((which) => (
            <div key={which}>
              <h4>{which === "before" ? "변경 전" : "변경 후"}</h4>
              {row[which].map((r) => (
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
            </div>
          ))}
        </article>
      ))}
      {!rows.length && <p>표시할 이력이 없습니다.</p>}
    </section>
  );
}
