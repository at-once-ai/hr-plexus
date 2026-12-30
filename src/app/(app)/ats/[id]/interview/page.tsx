import Link from "next/link";
import { interviewPlan } from "@/modules/ats";
import { AssignForm, PlanForm } from "../../interview-forms";
import { loadAts } from "../../view";

export default async function InterviewPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadAts((tx) => interviewPlan(tx, id));
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const p = result.value;
  return (
    <>
      <p>
        <Link href={`/ats/${p.posting.id}`}>← 공고: {p.posting.title}</Link>
      </p>
      <section className="panel" aria-labelledby="plan-heading">
        <h2 id="plan-heading">면접 이름과 평가 항목</h2>
        {p.locked ? (
          <>
            <p className="notice">이 공고에 평가가 나와서 바꿀 수 없습니다.</p>
            <h3>면접</h3>
            <ol>
              {p.rounds.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ol>
            <h3>평가 항목(각 1~5점)</h3>
            <ul>
              {p.items.map((item) => (
                <li key={item.name}>
                  <strong>{item.name}</strong>
                  {item.guide ? <div className="muted">{item.guide}</div> : null}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <PlanForm
            postingId={p.posting.id}
            version={p.version}
            rounds={p.rounds}
            usedRounds={p.usedRounds}
            items={p.items}
          />
        )}
      </section>
      <section className="panel" aria-labelledby="assign-heading">
        <h2 id="assign-heading">면접관 배정</h2>
        {p.version === 0 ? (
          <p>면접 이름과 평가 항목을 먼저 저장해 주세요.</p>
        ) : p.interviewing === 0 ? (
          <p>
            지금 면접 단계인 지원자가 없습니다.{" "}
            <Link href={`/ats/${p.posting.id}/applicants`} prefetch={false}>
              지원자 목록에서 면접 단계로 옮기기
            </Link>
          </p>
        ) : (
          <>
            <p>
              지금 면접 단계인 지원자 <strong>{p.interviewing}명</strong> 모두에게 배정합니다. 한
              명에게만 배정하려면 지원서 화면을 여세요.
            </p>
            <AssignForm postingId={p.posting.id} planVersion={p.version} rounds={p.rounds} />
          </>
        )}
        <p className="field-help">
          나중에 면접 단계로 온 지원자는 따로 배정해야 합니다. 지원자가 면접 단계를 벗어나면 배정이
          끝나고 면접관은 지원서를 볼 수 없습니다. 휴직한 면접관도 볼 수 없습니다.
        </p>
      </section>
    </>
  );
}
