import Link from "next/link";
import { viewInterview } from "@/modules/ats";
import { ApplicationBody } from "../../ats/application-body";
import { EvaluationTable } from "../../ats/interview-section";
import { Split } from "../../ats/split";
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
      <Split
        names={["지원서", v.submitted ? "평가" : "내 평가"]}
        follow="left"
        left={
          <ApplicationBody
            id={v.applicationId}
            form={v.form}
            answers={v.answers}
            files={v.files}
            ask="필요하면 채용 담당자에게 물어보세요."
          />
        }
        right={
          <div className="panel">
            <h2>{v.submitted ? "평가" : "내 평가"}</h2>
            {v.submitted ? (
              <>
                <EvaluationTable
                  label={`${v.round} 평가`}
                  items={v.items}
                  people={v.evaluations.map((e) => ({
                    id: e.id,
                    head: (
                      <>
                        {e.name} {e.mine ? <span className="badge info">내 평가</span> : null}
                        <div className="muted">{formatAt(e.submittedAt, timezone)}</div>
                      </>
                    ),
                    evaluation: e,
                    empty: "",
                  }))}
                />
                <p className="field-help">
                  같은 면접의 다른 면접관이 평가를 내면 여기에 함께 보입니다.
                </p>
              </>
            ) : (
              <>
                <p className="field-help">
                  다른 면접관의 평가는 내 평가를 낸 뒤에 보입니다. 쓰는 동안 저장되지 않으니 한 번에
                  내 주세요.
                </p>
                <EvaluationForm id={v.id} itemsVersion={v.itemsVersion} items={v.items} />
              </>
            )}
          </div>
        }
      />
    </main>
  );
}
