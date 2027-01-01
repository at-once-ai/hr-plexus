import Link from "next/link";
import { hoursDesk } from "@/modules/ats";
import { addMinutes, dayLabel } from "@/modules/ats/client";
import { loadAts } from "../../ats/view";
import { HoursForm } from "../hours-form";

export const dynamic = "force-dynamic";

// 면접관이 면접을 볼 수 있는 시간을 표시한다(PRD 5.10 X2).
export default async function HoursPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string | string[] }>;
}) {
  const { week } = await searchParams;
  const result = await loadAts((tx) => hoursDesk(tx, typeof week === "string" ? week : ""));
  return (
    <main className="page wide">
      <p className="back">
        <Link href="/interviews">← 면접 평가</Link>
      </p>
      <header className="page-head">
        <h1>면접 가능한 시간</h1>
      </header>
      {!result.ok ? (
        <p className="alert">{result.message}</p>
      ) : (
        <>
          <p className="muted">
            면접을 볼 수 있는 시간을 고르세요. 채용 담당자가 면접관이 모두 비는 시간을 찾아
            지원자에게 보냅니다.
          </p>
          <nav className="button-row" aria-label="주 고르기">
            {result.value.weeks.map((w, i) => (
              <Link
                key={w}
                className={w === result.value.week ? "btn" : "btn secondary"}
                href={`/interviews/hours?week=${w}`}
                prefetch={false}
                aria-current={w === result.value.week ? "page" : undefined}
              >
                {i === 0 ? "이번 주" : i === 1 ? "다음 주" : `${dayLabel(w)}~`}
              </Link>
            ))}
          </nav>
          <section className="panel" aria-labelledby="hours-heading">
            <h2 id="hours-heading">
              {dayLabel(result.value.week)}부터{" "}
              {dayLabel(addMinutes(`${result.value.week}T00:00`, 6 * 1440).slice(0, 10))}까지
            </h2>
            <HoursForm
              key={result.value.week}
              week={result.value.week}
              now={result.value.now}
              saved={result.value.hours}
              locked={result.value.locked}
            />
          </section>
        </>
      )}
    </main>
  );
}
