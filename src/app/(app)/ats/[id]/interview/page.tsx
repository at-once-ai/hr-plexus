import Link from "next/link";
import { interviewPlan, listTemplates, postingHead } from "@/modules/ats";
import { fitTemplate, INTERVIEW } from "@/modules/ats/client";
import { formatAt, loadShell } from "../../../shell";
import { AssignForm } from "../../interview-forms";
import { PlanForm, PlanSummary, SaveTemplateForm } from "../../plan-form";
import { PostingHead } from "../../posting-head";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";

export default async function InterviewPlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ template?: string; done?: string }>;
}) {
  const { id } = await params;
  const { template: templateId, done } = await searchParams;
  const result = await loadAts(async (tx) => ({
    head: await postingHead(tx, id),
    plan: await interviewPlan(tx, id),
    templates: await listTemplates(tx),
  }));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, plan: p, templates } = result.value;
  // 고른 서식은 양식에만 채운다. 저장해야 공고에 들어간다.
  const template = p.locked ? undefined : templates.find((x) => x.id === templateId);
  // 면접 이름은 전형 단계에서 정하므로 서식에서는 평가 항목만 가져온다.
  const items = template ? fitTemplate(template, p.interviews) : p.items;
  const filled = p.interviews.filter((x) => x.count > 0);
  const { timezone } = await loadShell();
  const received = (at: Date | null) =>
    at ? `${formatAt(at, timezone).slice(0, 16)} 접수` : "접수일 없음";
  return (
    <>
      <PostingHead head={head} tab="interview" />
      <section className="panel" aria-labelledby="plan-heading">
        <h2 id="plan-heading">1. 평가표</h2>
        <p className="muted">
          면접의 이름과 순서는{" "}
          <Link href={`/ats/${p.posting.id}/stages`} prefetch={false}>
            전형 단계
          </Link>
          에서 정합니다.
        </p>
        {p.interviews.length === 0 ? (
          <p className="notice">이 공고에는 면접 단계가 없습니다.</p>
        ) : p.version === 0 ? (
          <p className="muted">
            면접관은 여기서 정한 항목마다 1~5점과 근거를 적습니다. 먼저 정해야 면접관을 배정할 수
            있습니다.
          </p>
        ) : (
          <PlanSummary interviews={p.interviews} items={p.items} />
        )}
        {p.interviews.length === 0 ? null : p.locked ? (
          <p className="notice">이 공고에 평가가 나와서 바꿀 수 없습니다.</p>
        ) : (
          <>
            {templates.length > 0 ? (
              <form className="template-pick" action={`/ats/${p.posting.id}/interview`}>
                <label>
                  서식 불러오기
                  <select name="template" required defaultValue={template?.id ?? ""}>
                    <option value="">서식을 고르세요</option>
                    {templates.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="secondary">
                  불러오기
                </button>
                <p className="field-help">
                  불러오면 아래에서 고치고 저장하지 않은 내용은 사라집니다.
                </p>
              </form>
            ) : null}
            {template ? (
              <p className="alert warning" role="status">
                "{template.name}" 서식을 아래에 채웠습니다. 아직 저장하지 않았습니다. 확인한 뒤
                "평가 항목 저장"을 눌러야 이 공고에 들어갑니다.
                {template.rounds.length !== p.interviews.length && p.interviews.length > 1
                  ? " 서식과 면접 수가 달라 모든 면접에서 쓰게 두었습니다. 항목마다 쓰는 면접을 골라 주세요."
                  : ""}
              </p>
            ) : null}
            <PlanForm
              key={template?.id ?? "plan"}
              postingId={p.posting.id}
              version={p.version}
              fromTemplate={template?.name}
              interviews={p.interviews}
              saved={done === "plan" ? "평가 항목을 저장했습니다." : undefined}
              items={items}
            />
          </>
        )}
        {p.version > 0 && p.interviews.length > 0 ? (
          <SaveTemplateForm postingId={p.posting.id} planVersion={p.version} />
        ) : null}
      </section>
      <section className="panel" aria-labelledby="status">
        <h2 id="status">2. 면접관 배정과 진행 상황</h2>
        {p.version === 0 ? (
          <p>평가 항목을 먼저 저장해 주세요.</p>
        ) : p.interviewing === 0 ? (
          <p>
            지금 면접 단계인 지원자가 없습니다.{" "}
            <Link href={`/ats/${p.posting.id}/applicants?view=list`} prefetch={false}>
              지원자 목록에서 면접 단계로 옮기기
            </Link>
          </p>
        ) : (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>지원자</th>
                    <th>지금 면접</th>
                    {p.interviews.map((r) => (
                      <th key={r.round}>{r.name}</th>
                    ))}
                    <th>배정</th>
                  </tr>
                </thead>
                <tbody>
                  {p.people.map((x) => (
                    <tr key={x.id}>
                      <td className="nowrap">
                        <Link
                          href={`/ats/${p.posting.id}/applicants/${x.id}?view=list`}
                          prefetch={false}
                        >
                          {x.name}
                        </Link>{" "}
                        {x.interviewers.every((r) => r.ended || r.round !== x.round) ? (
                          <span className="badge danger">면접관 없음</span>
                        ) : null}
                        {/* 이름이 같은 지원자와 중복 지원을 구분한다. */}
                        <div className="muted">{received(x.receivedAt)}</div>
                      </td>
                      <td className="nowrap">
                        {p.interviews.find((r) => r.round === x.round)?.name}
                      </td>
                      {p.interviews.map(({ round }) => {
                        const here = x.interviewers.filter((r) => r.round === round);
                        return (
                          <td key={round}>
                            {here.length === 0 ? <span className="muted">-</span> : null}
                            {here.map((r) => (
                              <div key={r.id} className="nowrap">
                                {r.name}{" "}
                                {r.submitted ? (
                                  <span className="badge success">
                                    {r.ended ? "평가 냄(배정 끝남)" : "평가 냄"}
                                  </span>
                                ) : r.away ? (
                                  <span className="badge danger">지금 볼 수 없음</span>
                                ) : (
                                  <span className="badge warning">평가 전</span>
                                )}
                              </div>
                            ))}
                          </td>
                        );
                      })}
                      <td className="nowrap">
                        <Link
                          href={`/ats/${p.posting.id}/interview?who=${x.id}#assign`}
                          prefetch={false}
                          aria-label={`${x.name} 면접관 배정하기`}
                        >
                          배정하기
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {p.interviewing > INTERVIEW.status ? (
              <p className="muted">
                면접 단계 {p.interviewing}명 가운데 할 일이 있는 사람부터 {INTERVIEW.status}명만
                보입니다.{" "}
                <Link href={`/ats/${p.posting.id}/applicants?view=list`} prefetch={false}>
                  지원자 목록에서 보기
                </Link>
              </p>
            ) : null}
            <h3 id="assign">면접관 배정하기</h3>
            <AssignForm
              postingId={p.posting.id}
              planVersion={p.version}
              interviews={filled}
              people={p.people.map((x) => ({
                id: x.id,
                round: x.round,
                label: `${x.name} (${received(x.receivedAt)})`,
              }))}
            />
          </>
        )}
        <p className="field-help">
          나중에 면접 단계로 온 지원자는 따로 배정해야 합니다. 지원자가 그 면접을 벗어나면 배정이
          끝나고 면접관은 지원서를 볼 수 없습니다. 휴직한 면접관도 볼 수 없습니다.
        </p>
      </section>
    </>
  );
}
