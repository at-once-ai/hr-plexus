import Link from "next/link";
import type { ReactNode } from "react";
import type { applicantInterviews } from "@/modules/ats";
import { roundItems } from "@/modules/ats/client";
import { AssignButton, EndButton, ReplaceButton } from "./interview-forms";

type Interviews = Awaited<ReturnType<typeof applicantInterviews>>;
type Evaluation = { scores: { score: number; note: string }[]; comment: string };

type Sheet = { version: number; items: { name: string }[]; current: boolean };
type Column = { id: string; head: ReactNode; evaluation: Evaluation | null; empty: string };

// 낼 때의 평가 항목이 다르면 표를 나눈다(N10). 한 표에 섞으면 다른 기준의 점수를 견주게 된다.
export function EvaluationTables({
  label,
  items,
  people,
}: {
  label: string;
  // 지금 평가 항목
  items: { name: string }[];
  people: (Column & { sheet: Sheet | null })[];
}) {
  const now = people.filter((p) => !p.sheet || p.sheet.current);
  const old = new Map<number, { items: Sheet["items"]; people: typeof people }>();
  for (const p of people) {
    if (!p.sheet || p.sheet.current) continue;
    const group = old.get(p.sheet.version) ?? { items: p.sheet.items, people: [] };
    group.people.push(p);
    old.set(p.sheet.version, group);
  }
  return (
    <>
      {now.length > 0 ? <EvaluationTable label={label} items={items} people={now} /> : null}
      {[...old].map(([version, group]) => (
        <div key={version} className="old-sheet">
          <p className="alert warning">
            이전 평가 항목으로 낸 평가입니다. 지금 항목과 기준이 달라 점수를 그대로 비교하기
            어렵습니다.
          </p>
          <EvaluationTable
            label={`${label}(이전 항목)`}
            items={group.items}
            people={group.people}
          />
        </div>
      ))}
    </>
  );
}

// 항목 × 면접관(W13). 평균과 순위는 내지 않는다(V7).
function EvaluationTable({
  label,
  items,
  people,
}: {
  label: string;
  items: { name: string }[];
  // evaluation이 없으면 empty를 보인다
  people: Column[];
}) {
  return (
    <div className="table-wrap">
      <table className="evaluation-table" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">항목</th>
            {people.map((p) => (
              <th key={p.id} scope="col">
                {p.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => (
            <tr key={item.name}>
              <th scope="row">{item.name}</th>
              {people.map((p) => (
                <td key={p.id}>
                  {p.evaluation ? (
                    <>
                      <strong>{p.evaluation.scores[i]?.score}점</strong>
                      <div className="helpdesk-text">{p.evaluation.scores[i]?.note}</div>
                    </>
                  ) : (
                    <span className="muted">{p.empty}</span>
                  )}
                </td>
              ))}
            </tr>
          ))}
          {people.some((p) => p.evaluation?.comment) ? (
            <tr>
              <th scope="row">전체 의견</th>
              {people.map((p) => (
                <td key={p.id}>
                  {p.evaluation ? (
                    <div className="helpdesk-text">{p.evaluation.comment || "적지 않음"}</div>
                  ) : (
                    <span className="muted">{p.empty}</span>
                  )}
                </td>
              ))}
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

const NoPlan = ({ postingId }: { postingId: string }) => (
  <p>
    평가 항목을 아직 정하지 않았습니다.{" "}
    <Link href={`/ats/${postingId}/interview`} prefetch={false}>
      면접 준비로 가기
    </Link>
  </p>
);

// 맡은 HR의 지원서 화면: 받은 평가를 면접마다 모아 본다.
export function EvaluationsPane({
  postingId,
  canAssign,
  interviews: { version, interviews, items, assignments },
  at,
}: {
  postingId: string;
  canAssign: boolean;
  interviews: Interviews;
  at: (value: Date | null) => string;
}) {
  if (version === 0) return <NoPlan postingId={postingId} />;
  // 평가 없이 배정이 끝난 사람은 면접관 탭에만 보인다.
  const shown = assignments.filter((x) => x.submittedAt || !x.ended);
  if (shown.length === 0) {
    return (
      <p className="empty">
        {canAssign
          ? "아직 평가할 면접관이 없습니다. 면접관 탭에서 배정합니다."
          : "받은 평가가 없습니다. 면접관은 면접 단계에서 배정합니다."}
      </p>
    );
  }
  return (
    <>
      {interviews.map(({ round, name }) => {
        const people = shown.filter((x) => x.round === round);
        if (people.length === 0) return null;
        return (
          <div key={round}>
            <h3>{name}</h3>
            <p className="muted">
              {people.length}명 가운데 {people.filter((x) => x.submittedAt).length}명 냄
            </p>
            <EvaluationTables
              label={`${name} 평가`}
              items={roundItems(items, round)}
              people={people.map((x) => ({
                id: x.id,
                head: (
                  <>
                    {x.name} {x.empNo ? <span className="muted">{x.empNo}</span> : null}
                    {x.submittedAt ? (
                      <div className="muted">
                        {at(x.submittedAt)}
                        {x.ended ? " · 배정 끝남" : ""}
                      </div>
                    ) : null}
                  </>
                ),
                evaluation: x.evaluation,
                sheet: x.sheet,
                empty: x.hidden ? "내 평가를 낸 뒤 보임" : "아직",
              }))}
            />
          </div>
        );
      })}
      <p className="field-help">평균과 순위는 내지 않습니다. 점수와 근거를 함께 봐 주세요.</p>
    </>
  );
}

// 맡은 HR의 지원서 화면: 면접관 배정
export function InterviewersPane({
  postingId,
  applicationId,
  round: now,
  interviews: { version, interviews, assignments },
}: {
  postingId: string;
  applicationId: string;
  // 지원자가 지금 있는 면접. 면접 단계가 아니면 없다.
  round: number | null;
  interviews: Interviews;
}) {
  const current = interviews.find((x) => x.round === now);
  if (version === 0) return <NoPlan postingId={postingId} />;
  return (
    <>
      {assignments.length === 0 ? <p className="empty">배정한 면접관이 없습니다.</p> : null}
      {interviews.map(({ round, name }) => {
        const people = assignments.filter((x) => x.round === round);
        return people.length === 0 ? null : (
          <div key={round}>
            <h3>{name}</h3>
            <ul className="interviewers">
              {people.map((x) => (
                <li key={x.id}>
                  <div>
                    <strong>{x.name}</strong>{" "}
                    {x.empNo ? <span className="muted">{x.empNo}</span> : null}{" "}
                    {x.submittedAt ? (
                      <span className="badge success">평가 냄</span>
                    ) : (
                      <span className="badge">{x.ended ? "평가 없이 끝남" : "평가 전"}</span>
                    )}{" "}
                    {x.ended ? <span className="badge">배정 끝남</span> : null}
                    {x.away ? <span className="badge warning">지금 볼 수 없음</span> : null}
                  </div>
                  {x.ended ? null : (
                    <div className="button-row">
                      {x.submittedAt ? null : (
                        <ReplaceButton
                          assignmentId={x.id}
                          name={x.name}
                          assigned={people.filter((o) => !o.ended).map((o) => o.userId)}
                        />
                      )}
                      <EndButton
                        postingId={postingId}
                        assignmentId={x.id}
                        name={x.name}
                        last={!people.some((o) => o.id !== x.id && !o.ended && !o.away)}
                        submitted={x.submittedAt !== null}
                      />
                    </div>
                  )}
                  {x.away && !x.submittedAt ? (
                    <p className="field-help">
                      지금 재직 중이 아니거나 계정이 중지되어 지원서를 볼 수 없습니다. 복직하거나
                      계정을 다시 켜면 볼 수 있습니다. 기다리기 어려우면 배정을 끝내고 다른 면접관을
                      배정하세요.
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {current ? (
        <>
          <h3>{current.name} 면접관 더하기</h3>
          <AssignButton
            postingId={postingId}
            round={current.round}
            one={applicationId}
            people={[]}
            assigned={assignments
              .filter((x) => x.round === current.round && !x.ended)
              .map((x) => x.userId)}
          />
          <p className="field-help">
            여기서 바꾸면 이 지원자에게만 적용됩니다. 앞으로 오는 지원자의 면접관은{" "}
            <Link href={`/ats/${postingId}/interview#staff`} prefetch={false}>
              면접 준비
            </Link>
            에서 정합니다.
          </p>
        </>
      ) : (
        <p className="field-help">면접 단계의 지원자에게만 면접관을 배정할 수 있습니다.</p>
      )}
    </>
  );
}
