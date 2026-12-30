import Link from "next/link";
import { applicantInterviews, viewApplicant } from "@/modules/ats";
import { STAGE_BADGE, STAGES } from "@/modules/ats/client";
import { formatAt, loadShell } from "../../../../shell";
import { ApplicationBody } from "../../../application-body";
import { InterviewSection } from "../../../interview-section";
import { loadAts } from "../../../view";
import { MoveForm } from "../move-form";

export default async function ApplicantPage({
  params,
}: {
  params: Promise<{ id: string; applicant: string }>;
}) {
  const { applicant } = await params;
  const result = await loadAts(async (tx) => {
    const seen = await viewApplicant(tx, applicant);
    return { ...seen, interviews: await applicantInterviews(tx, seen.posting.id, seen.id) };
  });
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const a = result.value;
  const { timezone } = await loadShell();
  const base = `/ats/${a.posting.id}/applicants`;
  const at = (value: Date | null) => (value ? formatAt(value, timezone) : "-");
  return (
    <>
      <p>
        <Link href={base} prefetch={false}>
          ← 지원자 목록
        </Link>
      </p>
      <section className="panel" aria-labelledby="applicant-heading">
        <h2 id="applicant-heading">
          {a.answers.name} <span className={STAGE_BADGE[a.stage]}>{STAGES[a.stage]}</span>
        </h2>
        <p className="muted">{a.posting.title}</p>
        {a.duplicates.length > 0 ? (
          <div className="alert warning">
            이 공고에 이메일이나 휴대폰이 같은 지원서가 더 있습니다.
            <ul>
              {a.duplicates.map((d) => (
                <li key={d.id}>
                  <Link href={`${base}/${d.id}`} prefetch={false}>
                    {at(d.receivedAt)}에 접수한 지원서
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {a.emailConfirmed ? null : (
          <p className="field-help">
            지원자가 메일에서 이메일 확인을 아직 하지 않았습니다. 접수는 정상이지만 주소가 틀렸을 수
            있으니 중요한 연락은 전화로도 해 주세요.
          </p>
        )}
        <dl className="workspace-facts">
          <div>
            <dt>이메일</dt>
            <dd>
              {a.answers.email}{" "}
              {a.emailConfirmed ? null : <span className="badge warning">이메일 미확인</span>}
            </dd>
          </div>
          <div>
            <dt>휴대폰</dt>
            <dd>{a.answers.phone}</dd>
          </div>
          <div>
            <dt>접수한 때</dt>
            <dd>{at(a.receivedAt)}</dd>
          </div>
          <div>
            <dt>결과를 정한 때</dt>
            <dd>{a.decidedAt ? at(a.decidedAt) : "아직 정하지 않음"}</dd>
          </div>
        </dl>
      </section>

      <ApplicationBody
        id={a.id}
        form={a.form}
        answers={a.answers}
        files={a.files}
        ask="필요하면 지원자에게 물어보세요."
      />

      <section className="panel" aria-labelledby="move-heading">
        <h2 id="move-heading">단계 옮기기</h2>
        <MoveForm
          postingId={a.posting.id}
          targets={[
            {
              id: a.id,
              version: a.version,
              stage: a.stage,
              waiting: a.interviews.assignments.filter((x) => !x.ended && !x.submittedAt).length,
            },
          ]}
        />
      </section>

      <InterviewSection
        postingId={a.posting.id}
        applicationId={a.id}
        canAssign={a.stage === "interview"}
        interviews={a.interviews}
        at={at}
      />

      <section className="panel" aria-labelledby="stage-history-heading">
        <h2 id="stage-history-heading">단계 이력</h2>
        <ul className="summary">
          {a.history.map((h) => (
            <li key={h.version}>
              <strong>
                {STAGES[h.from]} → {STAGES[h.to]}
              </strong>{" "}
              {at(h.at)}
              {h.reason ? <div className="helpdesk-text">이유: {h.reason}</div> : null}
            </li>
          ))}
          <li>
            <strong>접수</strong> {at(a.receivedAt)}
          </li>
        </ul>
        <p className="field-help">
          지원서를 열거나 단계를 옮긴 사람은 시스템 관리자가 감사 로그에서 확인합니다.
        </p>
      </section>
    </>
  );
}
