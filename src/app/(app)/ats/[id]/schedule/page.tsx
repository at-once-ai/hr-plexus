import Link from "next/link";
import { postingHead, scheduleDesk } from "@/modules/ats";
import { PostingHead } from "../../posting-head";
import { ScheduleForm } from "../../schedule-form";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";

const STATUS = {
  proposed: { label: "답을 기다리는 중", badge: "badge info" },
  booked: { label: "시간 정해짐", badge: "badge success" },
  asked: { label: "다른 시간을 부탁함", badge: "badge danger" },
  late: { label: "기한이 지남", badge: "badge warning" },
} as const;

// 면접 시간 잡기(PRD 5.2 T4, 5.10 X2)
export default async function SchedulePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ round?: string | string[] }>;
}) {
  const [{ id }, { round }] = await Promise.all([params, searchParams]);
  const result = await loadAts(async (tx) => ({
    head: await postingHead(tx, id),
    desk: await scheduleDesk(tx, id, Number(round)),
  }));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, desk } = result.value;
  return (
    <>
      <PostingHead head={head} tab="schedule" />
      {!desk ? (
        <p className="empty">
          면접 단계가 없습니다. <Link href={`/ats/${id}/stages`}>전형 단계</Link>에서 면접을 먼저
          더해 주세요.
        </p>
      ) : (
        <>
          <nav className="button-row" aria-label="면접 고르기">
            {desk.interviews.map((x) => (
              <Link
                key={x.round}
                className={x.round === desk.round ? "btn" : "btn secondary"}
                href={`/ats/${id}/schedule?round=${x.round}`}
                prefetch={false}
                aria-current={x.round === desk.round ? "page" : undefined}
              >
                {x.name}
              </Link>
            ))}
          </nav>
          <section className="panel" aria-labelledby="now-heading">
            <h2 id="now-heading">지원자 {desk.people.length}명</h2>
            {desk.people.length === 0 ? (
              <p className="empty">지금 이 면접 단계에 있는 지원자가 없습니다.</p>
            ) : (
              <ul className="summary">
                {desk.people.map((p) => (
                  <li key={p.id}>
                    <strong>{p.name}</strong>{" "}
                    {p.schedule ? (
                      <>
                        <span className={STATUS[p.schedule.status].badge}>
                          {STATUS[p.schedule.status].label}
                        </span>{" "}
                        {p.schedule.mail === "failed" ? (
                          <span className="badge danger">메일을 보내지 못함</span>
                        ) : p.schedule.mail === "unknown" ? (
                          <span className="badge danger">메일이 나갔는지 모름</span>
                        ) : p.schedule.bookedMail === "failed" ? (
                          <span className="badge warning">확인 메일을 보내지 못함</span>
                        ) : p.schedule.bookedMail === "unknown" ? (
                          <span className="badge warning">확인 메일이 나갔는지 모름</span>
                        ) : null}{" "}
                        {p.schedule.clash ? (
                          <span className="badge danger">다른 면접과 겹침</span>
                        ) : null}{" "}
                        {p.schedule.at ? <strong>{p.schedule.at}</strong> : null}{" "}
                        <span className="muted">
                          {p.schedule.at
                            ? p.schedule.place
                            : p.schedule.status === "asked"
                              ? ""
                              : `${p.schedule.replyBy}까지`}
                        </span>
                        {p.schedule.ask ? (
                          <p className="helpdesk-text">부탁한 시간: {p.schedule.ask}</p>
                        ) : null}
                      </>
                    ) : (
                      <span className="badge">제안하지 않음</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {desk.people.length > 0 && !desk.ended ? (
            <section className="panel" aria-labelledby="propose-heading">
              <h2 id="propose-heading">시간 제안하기</h2>
              <p className="alert warning">
                시험 단계입니다. 보내도 실제 메일은 나가지 않고, 지원자 링크가 아래에 보입니다.
              </p>
              <ScheduleForm key={desk.round} postingId={id} desk={desk} />
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
