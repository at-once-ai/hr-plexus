import Link from "next/link";
import type { applicantInterviews } from "@/modules/ats";
import { AssignForm, EndForm } from "./interview-forms";

export type EvaluationView = {
  items: { name: string }[];
  scores: { score: number; note: string }[];
  comment: string;
};

export function EvaluationBody({ items, scores, comment }: EvaluationView) {
  return (
    <>
      <dl className="workspace-facts">
        {items.map((item, i) => (
          <div key={item.name}>
            <dt>{item.name}</dt>
            <dd>
              <strong>{scores[i]?.score}점</strong>
              <div className="helpdesk-text">{scores[i]?.note}</div>
            </dd>
          </div>
        ))}
      </dl>
      {comment ? <p className="helpdesk-text">전체 의견: {comment}</p> : null}
    </>
  );
}

// 맡은 HR의 지원서 화면: 면접관 배정과 받은 평가
export function InterviewSection({
  postingId,
  applicationId,
  canAssign,
  interviews: { version, rounds, items, assignments },
  at,
}: {
  postingId: string;
  applicationId: string;
  canAssign: boolean;
  interviews: Awaited<ReturnType<typeof applicantInterviews>>;
  at: (value: Date | null) => string;
}) {
  return (
    <section className="panel" aria-labelledby="interview-heading">
      <h2 id="interview-heading">면접과 평가</h2>
      {rounds.length === 0 ? (
        <p>
          면접 이름과 평가 항목을 아직 정하지 않았습니다.{" "}
          <Link href={`/ats/${postingId}/interview`} prefetch={false}>
            면접 준비로 가기
          </Link>
        </p>
      ) : null}
      {rounds.map((round, i) => {
        const people = assignments.filter((x) => x.round === i + 1);
        return people.length === 0 ? null : (
          <div key={round}>
            <h3>{round}</h3>
            <ul className="summary">
              {people.map((x) => (
                <li key={x.id}>
                  <strong>{x.name}</strong>{" "}
                  {x.empNo ? <span className="muted">{x.empNo}</span> : null}{" "}
                  {x.submittedAt ? (
                    <span className="badge success">평가 냄</span>
                  ) : (
                    <span className="badge">{x.ended ? "평가 없이 끝남" : "평가 전"}</span>
                  )}{" "}
                  {x.ended ? <span className="badge">배정 끝남</span> : null}
                  {x.away ? <span className="badge warning">지금 볼 수 없음</span> : null}
                  {x.away && !x.submittedAt ? (
                    <p className="field-help">
                      지금 재직 중이 아니거나 계정이 중지되어 지원서를 볼 수 없습니다. 복직하거나
                      계정을 다시 켜면 볼 수 있습니다. 기다리기 어려우면 배정을 끝내고 다른 면접관을
                      배정하세요.
                    </p>
                  ) : null}
                  {x.hidden ? (
                    <p className="field-help">
                      이 면접의 면접관이므로 내 평가를 낸 뒤에 볼 수 있습니다.
                    </p>
                  ) : null}
                  {x.evaluation ? (
                    <details>
                      <summary>평가 보기 ({at(x.submittedAt)})</summary>
                      <EvaluationBody items={items} {...x.evaluation} />
                    </details>
                  ) : null}
                  {x.ended ? null : (
                    <EndForm postingId={postingId} assignmentId={x.id} name={x.name} />
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {rounds.length === 0 ? null : canAssign ? (
        <AssignForm
          postingId={postingId}
          planVersion={version}
          applicationId={applicationId}
          rounds={rounds}
        />
      ) : (
        <p className="field-help">면접 단계의 지원자에게만 면접관을 배정할 수 있습니다.</p>
      )}
    </section>
  );
}
