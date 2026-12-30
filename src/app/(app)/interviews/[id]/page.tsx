import Link from "next/link";
import { viewInterview } from "@/modules/ats";
import { ApplicationBody } from "../../ats/application-body";
import { EvaluationBody } from "../../ats/interview-section";
import { loadAts } from "../../ats/view";
import { formatAt, loadShell } from "../../shell";
import { EvaluationForm } from "./evaluation-form";

export const dynamic = "force-dynamic";

export default async function InterviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { id } = await params;
  const { done } = await searchParams;
  const result = await loadAts((tx) => viewInterview(tx, id));
  const { timezone } = await loadShell();
  const back = (
    <p>
      <Link href="/interviews" prefetch={false}>
        ← 배정된 지원자
      </Link>
    </p>
  );
  if (!result.ok) {
    return (
      <main className="page wide">
        <header className="page-head">
          <h1>면접 평가</h1>
        </header>
        {back}
        <p className="alert">{result.message}</p>
      </main>
    );
  }
  const v = result.value;
  return (
    <main className="page wide">
      <header className="page-head">
        <h1>{v.answers.name}</h1>
        <p className="muted">
          {v.title} · {v.round}
        </p>
      </header>
      {back}
      {done && v.submitted ? (
        <p className="alert success" role="status">
          평가를 냈습니다.
        </p>
      ) : null}
      <ApplicationBody
        id={v.applicationId}
        form={v.form}
        answers={v.answers}
        files={v.files}
        ask="필요하면 채용 담당자에게 물어보세요."
      />
      <section className="panel" aria-labelledby="evaluation-heading">
        <h2 id="evaluation-heading">{v.submitted ? "평가" : "내 평가"}</h2>
        {v.submitted ? (
          <>
            {v.evaluations.map((e) => (
              <article key={e.id}>
                <h3>
                  {e.name} {e.mine ? <span className="badge info">내 평가</span> : null}
                </h3>
                <p className="muted">{formatAt(e.submittedAt, timezone)}</p>
                <EvaluationBody items={v.items} scores={e.scores} comment={e.comment} />
              </article>
            ))}
            <p className="field-help">
              같은 면접의 다른 면접관이 평가를 내면 여기에 함께 보입니다.
            </p>
          </>
        ) : (
          <>
            <p className="field-help">
              다른 면접관의 평가는 내 평가를 낸 뒤에 보입니다. 쓰는 동안 저장되지 않으니 한 번에 내
              주세요.
            </p>
            <EvaluationForm id={v.id} itemsVersion={v.itemsVersion} items={v.items} />
          </>
        )}
      </section>
    </main>
  );
}
