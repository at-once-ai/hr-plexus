import Link from "next/link";
import { viewInterview } from "@/modules/ats";
import { ApplicationBody } from "../../ats/application-body";
import { HandOverButton } from "../../ats/interview-forms";
import { InterviewGuide } from "../../ats/interview-guide";
import { EvaluationTables } from "../../ats/interview-section";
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
      <InterviewGuide />
      <Split
        names={["지원서", v.submitted ? "평가" : "내 평가"]}
        follow="left"
        left={
          <ApplicationBody
            id={v.applicationId}
            form={v.form}
            criteria={v.criteria}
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
                {v.changed ? (
                  <p className="notice" role="status">
                    HR이 평가 항목을 바꿨습니다. 이미 낸 평가는 낼 때의 항목으로 그대로 남습니다.
                  </p>
                ) : null}
                <EvaluationTables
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
                    sheet: e.sheet,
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
                  다른 면접관의 평가는 내 평가를 낸 뒤에 보입니다. 쓰는 내용은 자동으로 임시
                  저장되며, 내기 전에는 나만 볼 수 있습니다.
                </p>
                {v.changed ? (
                  <p className="alert warning" role="status">
                    HR이 평가 항목을 바꿨습니다. 쓰던 평가가 있었다면 지워졌으니 새 항목으로 써
                    주세요.
                  </p>
                ) : null}
                {v.started ? (
                  <p className="field-help">평가를 쓰기 시작해 면접관을 바꿀 수 없습니다.</p>
                ) : (
                  <HandOverButton assignmentId={v.id} others={v.others} asked={v.asked} />
                )}
                <EvaluationForm id={v.id} />
              </>
            )}
          </div>
        }
      />
    </main>
  );
}
