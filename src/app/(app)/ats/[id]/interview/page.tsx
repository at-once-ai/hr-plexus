import Link from "next/link";
import { interviewPlan, listTemplates, postingHead } from "@/modules/ats";
import { CHANGE_KINDS, fitTemplate, INTERVIEW } from "@/modules/ats/client";
import { formatAt, loadShell } from "../../../shell";
import { AssignButton, ConfirmChangeForm, StaffButton } from "../../interview-forms";
import { InterviewGuide } from "../../interview-guide";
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
  const template = templates.find((x) => x.id === templateId);
  // 면접 이름은 전형 단계에서 정하므로 서식에서는 평가 항목만 가져온다.
  const items = template ? fitTemplate(template, p.interviews) : p.items;
  const { timezone } = await loadShell();
  const received = (at: Date | null) =>
    at ? `${formatAt(at, timezone).slice(0, 16)} 접수` : "접수일 없음";
  return (
    <>
      <PostingHead head={head} tab="interview" />
      {p.changes.length > 0 || p.itemsChanged ? (
        <section className="panel" aria-labelledby="changes">
          <h2 id="changes">확인할 변경 {p.changes.length + Number(p.itemsChanged)}건</h2>
          <ul className="interviewers">
            {p.itemsChanged ? (
              <li>
                <div>
                  <span className="badge warning">평가 항목 바뀜</span> 다른 HR 담당자가 이 공고의
                  평가 항목을 바꿨습니다. 아래 평가표에서 확인하세요.
                </div>
                <ConfirmChangeForm
                  postingId={p.posting.id}
                  itemsVersion={p.itemsVersion}
                  label="평가 항목 변경 확인"
                />
              </li>
            ) : null}
            {p.changes.map((x) => (
              <li key={x.id}>
                <div>
                  <span className={x.kind === "schedule" ? "badge danger" : "badge warning"}>
                    {CHANGE_KINDS[x.kind]}
                  </span>{" "}
                  <Link
                    href={`/ats/${p.posting.id}/applicants/${x.applicationId}?view=list`}
                    prefetch={false}
                  >
                    {x.applicant}
                  </Link>{" "}
                  <span className="muted">
                    {p.interviews.find((r) => r.round === x.round)?.name}
                  </span>
                  <div>
                    {x.from}
                    {x.to ? ` → ${x.to}` : ""} · {x.reason}
                  </div>
                  <div className="muted">{formatAt(x.createdAt, timezone).slice(0, 16)}</div>
                </div>
                <ConfirmChangeForm
                  postingId={p.posting.id}
                  id={x.id}
                  label={`${x.applicant} 면접관 변경 확인`}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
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
            면접관은 여기서 정한 항목마다 1~5점과 근거를 적습니다. 먼저 정해야 면접관이 배정됩니다.
          </p>
        ) : (
          <PlanSummary interviews={p.interviews} items={p.items} />
        )}
        {p.interviews.length === 0 ? null : (
          <>
            {templates.length > 0 ? (
              <form className="template-pick" action={`/ats/${p.posting.id}/interview`}>
                <label>
                  지난 평가표 가져오기
                  <select name="template" required defaultValue={template?.id ?? ""}>
                    <option value="">평가표를 고르세요</option>
                    {templates.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="secondary">
                  가져오기
                </button>
                <p className="field-help">
                  가져오면 아래에서 고치고 저장하지 않은 내용은 사라집니다.
                </p>
              </form>
            ) : null}
            {template ? (
              <p className="alert warning" role="status">
                "{template.name}" 평가표를 아래에 채웠습니다. 아직 저장하지 않았습니다. 확인한 뒤
                "평가 항목 저장"을 눌러야 이 공고에 들어갑니다.
                {template.rounds.length !== p.interviews.length && p.interviews.length > 1
                  ? " 가져온 평가표와 면접 수가 달라 모든 면접에서 쓰게 두었습니다. 항목마다 쓰는 면접을 골라 주세요."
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
      <section className="panel" aria-labelledby="staff">
        <h2 id="staff">2. 이 포지션의 면접관</h2>
        <p className="muted">
          면접마다 면접관을 정해 두면, 지원자가 그 면접으로 올 때 자동으로 배정됩니다. "
          {p.posting.title}"에만 적용됩니다.
        </p>
        {p.interviews.length === 0 ? (
          <p className="notice">이 공고에는 면접 단계가 없습니다.</p>
        ) : (
          <ul className="staff-rounds">
            {p.interviews.map((x) => {
              const here = p.people.filter((a) => a.round === x.round);
              return (
                <li key={x.round}>
                  <div>
                    <h3>{x.name}</h3>
                    <p className="staff-tags">
                      {x.staff.length === 0 ? (
                        <span className="badge warning">면접관을 정하지 않음</span>
                      ) : null}
                      {x.staff.map((person) => (
                        <span key={person.id} className="tag">
                          {person.name}
                          {person.away ? (
                            <span className="badge danger">면접관 확인 필요</span>
                          ) : null}
                        </span>
                      ))}
                    </p>
                    {x.staff.some((person) => person.away) ? (
                      <p className="field-help">
                        휴직·퇴사했거나 계정이 중지된 면접관은 빼고 배정합니다.
                      </p>
                    ) : null}
                  </div>
                  {p.ended ? null : (
                    <div className="button-row">
                      <StaffButton
                        postingId={p.posting.id}
                        title={p.posting.title}
                        interview={x}
                        others={p.interviews.filter((o) => o.round !== x.round)}
                      />
                      {p.version > 0 && here.length > 0 ? (
                        <AssignButton
                          postingId={p.posting.id}
                          round={x.round}
                          staff={x.staff.filter((person) => !person.away)}
                          people={here.map((a) => ({
                            id: a.id,
                            label: `${a.name} (${received(a.receivedAt)})`,
                          }))}
                        />
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="panel" aria-labelledby="status">
        <h2 id="status">3. 진행 상황</h2>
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
                    <th>평가 제출</th>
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
                        <SubmitBar
                          list={x.interviewers.filter(
                            (r) => r.round === x.round && (!r.ended || r.submitted),
                          )}
                        />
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
          </>
        )}
        <p className="field-help">
          지원자가 그 면접을 벗어나면 배정이 끝나고 면접관은 지원서를 볼 수 없습니다. 지원자 한 명의
          면접관만 바꾸려면 지원자 이름을 누르고 "면접관" 탭에서 바꿉니다.
        </p>
      </section>
      <InterviewGuide />
    </>
  );
}

// "3명 중 2명 제출"을 막대로 보인다.
function SubmitBar({ list }: { list: { submitted: boolean }[] }) {
  if (list.length === 0) return <span className="muted">-</span>;
  const done = list.filter((x) => x.submitted).length;
  const text = `${list.length}명 중 ${done}명 제출`;
  return (
    <span className="submit-bar">
      <progress max={list.length} value={done} aria-label={text} />
      <span>{text}</span>
    </span>
  );
}
