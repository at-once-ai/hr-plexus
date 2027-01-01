import Link from "next/link";
import { applicantInterviews, applicantNeighbors, viewApplicant } from "@/modules/ats";
import { isDecided, MOVE_MAX, stageBadge, stageFlow, stageName } from "@/modules/ats/client";
import { formatAt, loadShell } from "../../../../shell";
import { ApplicationBody } from "../../../application-body";
import { EvaluationsPane, InterviewersPane } from "../../../interview-section";
import { Split, Tabs } from "../../../split";
import { AtsUnavailable } from "../../../unavailable";
import { loadAts } from "../../../view";
import { MoveForm } from "../move-form";
import { UndoButton } from "../move-parts";

export default async function ApplicantPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; applicant: string }>;
  searchParams: Promise<Record<"view" | "stage" | "unread", string | string[] | undefined>>;
}) {
  const { applicant } = await params;
  const query = await searchParams;
  const result = await loadAts(async (tx) => {
    const seen = await viewApplicant(tx, applicant);
    return {
      ...seen,
      interviews: await applicantInterviews(tx, seen.posting.id, seen.id),
      // 들어온 목록의 순서대로 넘긴다. 다른 곳에서 바로 열었으면 지금 단계 안에서 넘긴다.
      near: await applicantNeighbors(tx, seen.posting.id, seen.id, {
        stage: String(query.stage ?? (query.view === "list" ? "" : seen.stage)),
        unread: query.unread === "1",
      }),
    };
  });
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const a = result.value;
  const { near } = a;
  const { timezone } = await loadShell();
  const base = `/ats/${a.posting.id}/applicants`;
  const at = (value: Date | null) => (value ? formatAt(value, timezone) : "-");
  const list = query.view === "list";
  // 목록을 거치지 않고 열었으면 돌아갈 보기를 정하지 않는다. 휴대폰은 목록, PC는 보드가 열린다.
  const view: Record<string, string> = list
    ? { view: "list" }
    : query.view === "board"
      ? { view: "board" }
      : {};
  const scope = new URLSearchParams(view);
  if (near.stage) scope.set("stage", near.stage);
  if (near.unread) scope.set("unread", "1");
  const back = new URLSearchParams(list ? scope : view);
  const page = Math.ceil(near.position / MOVE_MAX);
  if (list && page > 1) back.set("page", String(page));
  const step = (id: string | null, label: string) =>
    id ? (
      <Link className="btn secondary" href={`${base}/${id}?${scope}`} prefetch={false}>
        {label}
      </Link>
    ) : (
      <span className="btn secondary" aria-disabled="true">
        {label}
      </span>
    );
  const flow = stageFlow(a.stages);
  const place = flow.findIndex((s) => s.id === a.stage);
  const here = a.interviews.assignments.filter((x) => x.round === a.round && !x.ended);
  const moved = a.history[0];
  return (
    <>
      <div className="applicant-nav">
        <Link href={`${base}?${back}`} prefetch={false}>
          ← 지원자 목록
        </Link>
        <nav aria-label="지원자 넘기기">
          {step(near.previous, "이전")}
          <span className="muted">
            {near.unread
              ? `읽지 않은 지원서 ${near.total - 1}명 남음`
              : `${near.stage ? `${stageName(a.stages, near.stage)} 단계` : "전체"} ${near.position} / ${near.total}`}
          </span>
          {step(near.next, "다음")}
        </nav>
      </div>

      <section className="panel applicant-head" aria-labelledby="applicant-heading">
        <h1 id="applicant-heading">
          {a.answers.name}{" "}
          <span className={stageBadge(a.stage)}>{stageName(a.stages, a.stage)}</span>{" "}
          {a.emailConfirmed ? null : <span className="badge warning">이메일 미확인</span>}
        </h1>
        <p className="muted">
          {a.posting.title} · {at(a.receivedAt)} 접수
          {a.decidedAt ? ` · ${at(a.decidedAt)} 결과 정함` : ""}
        </p>
        <p className="applicant-contact">
          <span>{a.answers.email}</span> <span>{a.answers.phone}</span>
        </p>
        {a.stage === "rejected" ? null : (
          <ol className="stage-steps" aria-label="채용 단계">
            {flow.map((s, i) => (
              <li
                key={s.id}
                aria-current={i === place ? "step" : undefined}
                data-done={i <= place ? "" : undefined}
              >
                {s.name}
              </li>
            ))}
          </ol>
        )}
        <MoveForm
          postingId={a.posting.id}
          flow={flow}
          targets={[
            {
              id: a.id,
              version: a.version,
              stage: a.stage,
              waiting: here.filter((x) => !x.submittedAt).length,
            },
          ]}
        />
        <UndoButton
          postingId={a.posting.id}
          to={a.undoTo ? stageName(a.stages, a.undoTo) : ""}
          target={
            a.undoTo
              ? {
                  id: a.id,
                  version: a.version,
                  name: a.answers.name,
                  decided: isDecided(a.stage),
                  evaluated: a.interviews.assignments.some(
                    (x) => x.submittedAt !== null && x.submittedAt >= moved.at,
                  ),
                }
              : null
          }
        />
        {a.duplicates.length > 0 ? (
          <div className="alert warning">
            이 공고에 이메일이나 휴대폰이 같은 지원서가 더 있습니다.
            <ul>
              {a.duplicates.map((d) => (
                <li key={d.id}>
                  <Link href={`${base}/${d.id}?${scope}`} prefetch={false}>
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
      </section>

      <Split
        names={["지원서", "평가와 면접관"]}
        follow="right"
        left={
          <ApplicationBody
            id={a.id}
            form={a.form}
            criteria={a.criteria}
            answers={a.answers}
            files={a.files}
            ask="필요하면 지원자에게 물어보세요."
          />
        }
        right={
          <Tabs
            label="평가와 면접관"
            initial={a.round !== null && here.length === 0 ? 1 : 0}
            tabs={[
              {
                label: "평가",
                content: (
                  <EvaluationsPane
                    postingId={a.posting.id}
                    canAssign={a.round !== null}
                    interviews={a.interviews}
                    at={at}
                  />
                ),
              },
              {
                label: "면접관",
                content: (
                  <InterviewersPane
                    postingId={a.posting.id}
                    applicationId={a.id}
                    round={a.round}
                    interviews={a.interviews}
                  />
                ),
              },
              {
                label: "이력",
                content: (
                  <>
                    <ul className="summary">
                      {a.history.map((h) => (
                        <li key={h.version}>
                          <strong>
                            {stageName(a.stages, h.from)} → {stageName(a.stages, h.to)}
                          </strong>{" "}
                          {h.undo ? <span className="badge">되돌림</span> : null} {at(h.at)}
                          {h.notified === null ? null : (
                            <div className="muted">
                              {h.notified ? "안내가 나간 뒤 바꿈" : "안내가 나가기 전에 바꿈"}
                            </div>
                          )}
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
                  </>
                ),
              },
            ]}
          />
        }
      />
    </>
  );
}
