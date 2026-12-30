import { headers } from "next/headers";
import Link from "next/link";
import { applicantBoard, listApplicants, postingHead } from "@/modules/ats";
import { BOARD_MAX, STAGE_BADGE, STAGES, type Stage } from "@/modules/ats/client";
import { formatAt, loadShell } from "../../../shell";
import { PostingHead, PostingTodo } from "../../posting-head";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";
import { MoveForm } from "./move-form";

type Query = Record<"stage" | "page" | "view" | "unread", string | string[] | undefined>;

export default async function ApplicantsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Query>;
}) {
  const { id } = await params;
  const query = await searchParams;
  // 휴대폰은 목록을 먼저 보인다(W3). 단계나 쪽을 고르면 언제나 목록이다.
  const phone = /Mobi/i.test((await headers()).get("user-agent") ?? "");
  const board =
    query.view === "board" ||
    (!phone && !query.view && !query.stage && !query.page && !query.unread);
  const result = await loadAts(async (tx) => {
    const head = await postingHead(tx, id);
    return board
      ? { head, board: await applicantBoard(tx, id), list: null }
      : {
          head,
          board: null,
          list: await listApplicants(tx, id, {
            stage: String(query.stage ?? ""),
            unread: query.unread === "1",
            page: Number(query.page ?? 1),
          }),
        };
  });
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, ...views } = result.value;
  const base = `/ats/${head.id}/applicants`;
  return (
    <>
      <PostingHead head={head} tab="applicants" />
      <PostingTodo head={head} />
      <section aria-labelledby="applicants-heading">
        <div className="workspace-section-head">
          <h2 id="applicants-heading">지원자 {(views.board ?? views.list).total}명</h2>
          <nav className="view-switch" aria-label="보기 방식">
            <Link
              href={`${base}?view=board`}
              prefetch={false}
              aria-current={board ? "page" : undefined}
            >
              보드
            </Link>
            <Link
              href={`${base}?view=list`}
              prefetch={false}
              aria-current={board ? undefined : "page"}
            >
              목록
            </Link>
          </nav>
        </div>
        {views.board ? (
          <Board base={base} view={views.board} />
        ) : (
          <List base={base} view={views.list} page={String(query.page ?? "")} />
        )}
        <p className="field-help">
          접수한 지원서는 늦게 읽어도 지워지지 않습니다. 보관 기간은 합격이나 불합격을 정한 날부터
          셉니다.
        </p>
      </section>
    </>
  );
}

type Card = Awaited<ReturnType<typeof applicantBoard>>["applicants"][number];
// 이 단계에서 지금 할 일
function cardState(a: Card) {
  if (a.stage === "final") return { text: "결과 정할 차례", count: "", tone: "warning" };
  if (a.stage !== "interview") return null;
  if (a.waiting + a.submitted === 0) return { text: "면접관 없음", count: "", tone: "danger" };
  if (a.waiting > 0) {
    return {
      text: "평가 기다림",
      count: `${a.submitted}/${a.waiting + a.submitted}`,
      tone: "violet",
    };
  }
  return { text: "평가 모두 냄", count: `${a.submitted}/${a.submitted}`, tone: "success" };
}

async function Board({
  base,
  view,
}: {
  base: string;
  view: Awaited<ReturnType<typeof applicantBoard>>;
}) {
  const { timezone } = await loadShell();
  const rejected = view.byStage.rejected ?? 0;
  return (
    <>
      <div className="board">
        {(Object.keys(STAGES) as Stage[])
          .filter((stage) => stage !== "rejected")
          .map((stage) => {
            const count = view.byStage[stage] ?? 0;
            return (
              <section
                key={stage}
                className={stage === "passed" ? "goal" : undefined}
                aria-labelledby={`board-${stage}`}
              >
                <h3 id={`board-${stage}`}>
                  {STAGES[stage]} <span className="muted">{count}</span>
                </h3>
                {count === 0 ? <p className="muted">지원자가 없습니다</p> : null}
                <ul>
                  {view.applicants
                    .filter((a) => a.stage === stage)
                    .map((a) => {
                      const state = cardState(a);
                      return (
                        <li key={a.id}>
                          <Link href={`${base}/${a.id}?view=board&stage=${stage}`} prefetch={false}>
                            <span className="card-top">
                              <strong>{a.name}</strong>{" "}
                              <span className="muted">
                                {a.receivedAt
                                  ? `${formatAt(a.receivedAt, timezone).slice(5, 10)} 접수`
                                  : ""}
                              </span>
                            </span>{" "}
                            <span className="strips">
                              {a.unread ? <span className="strip info">읽지 않음</span> : null}{" "}
                              {state ? (
                                <span className={`strip ${state.tone}`}>
                                  {state.text} {state.count ? <span>{state.count}</span> : null}
                                </span>
                              ) : null}{" "}
                              {a.duplicated ? <span className="strip">중복 지원</span> : null}{" "}
                              {a.emailConfirmed ? null : (
                                <span className="strip">이메일 미확인</span>
                              )}
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                </ul>
                {count > BOARD_MAX ? (
                  <Link href={`${base}?stage=${stage}`} prefetch={false}>
                    {count - BOARD_MAX}명 더 보기
                  </Link>
                ) : null}
              </section>
            );
          })}
      </div>
      <p>
        {rejected > 0 ? (
          <Link href={`${base}?stage=rejected`} prefetch={false}>
            불합격 {rejected}명 보기
          </Link>
        ) : null}
      </p>
      <p className="field-help">
        단계는 지원자를 열어 한 명씩, 또는 목록에서 여러 명을 골라 옮깁니다.
      </p>
    </>
  );
}

async function List({
  base,
  view,
  page,
}: {
  base: string;
  view: Awaited<ReturnType<typeof listApplicants>>;
  page: string;
}) {
  const { timezone } = await loadShell();
  const link = (stage: Stage | null, to = 1, unread = false, id = "") => {
    const q = new URLSearchParams({ view: "list" });
    if (stage) q.set("stage", stage);
    if (unread) q.set("unread", "1");
    if (to > 1) q.set("page", String(to));
    return `${base}${id ? `/${id}` : ""}?${q}`;
  };
  return (
    <>
      <nav className="stage-filter" aria-label="단계별로 보기">
        <Link
          href={link(null)}
          prefetch={false}
          aria-current={view.stage || view.unread ? undefined : "page"}
        >
          전체 {view.total}
        </Link>
        {(Object.keys(STAGES) as Stage[]).map((key) => (
          <Link
            key={key}
            href={link(key)}
            prefetch={false}
            aria-current={view.stage === key && !view.unread ? "page" : undefined}
          >
            {STAGES[key]} {view.byStage[key] ?? 0}
          </Link>
        ))}
        <Link
          href={link(null, 1, true)}
          prefetch={false}
          aria-current={view.unread ? "page" : undefined}
        >
          읽지 않음
        </Link>
      </nav>
      {/* 쪽을 넘기면 양식을 비우고, 다 옮겨 쪽 번호가 줄어들 때는 안내를 남긴다. */}
      <MoveForm
        key={`${view.stage}-${view.unread}-${page}`}
        postingId={view.posting.id}
        targets={view.applicants}
      >
        {view.applicants.length === 0 ? (
          <p className="empty">
            {view.total === 0
              ? "아직 접수한 지원자가 없습니다."
              : "여기에 해당하는 지원자가 없습니다. 다른 단계를 골라 보세요."}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>고르기</th>
                  <th>이름</th>
                  <th>단계</th>
                  <th>접수한 때</th>
                  <th>첨부</th>
                </tr>
              </thead>
              <tbody>
                {view.applicants.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <input
                        key={a.version}
                        type="checkbox"
                        name="applicant"
                        value={`${a.id}:${a.version}`}
                        aria-label={`${a.name} 고르기`}
                      />
                    </td>
                    <td>
                      <Link href={link(view.stage, 1, view.unread, a.id)} prefetch={false}>
                        {a.name}
                      </Link>{" "}
                      {a.unread ? <span className="badge info">읽지 않음</span> : null}{" "}
                      {a.duplicated ? <span className="badge warning">중복 지원</span> : null}{" "}
                      {a.emailConfirmed ? null : (
                        <span className="badge warning">이메일 미확인</span>
                      )}
                    </td>
                    <td className="nowrap">
                      <span className={STAGE_BADGE[a.stage]}>{STAGES[a.stage]}</span>
                      {a.waiting > 0 ? (
                        <div className="muted">평가 전 면접관 {a.waiting}명</div>
                      ) : null}
                    </td>
                    <td className="nowrap">
                      {a.receivedAt ? formatAt(a.receivedAt, timezone) : "-"}
                    </td>
                    <td className="nowrap">{a.files > 0 ? `${a.files}개` : "없음"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </MoveForm>
      {view.pages > 1 ? (
        <p>
          {view.page > 1 ? (
            <Link href={link(view.stage, view.page - 1, view.unread)} prefetch={false}>
              ← 앞 쪽
            </Link>
          ) : null}{" "}
          {view.page} / {view.pages}쪽{" "}
          {view.page < view.pages ? (
            <Link href={link(view.stage, view.page + 1, view.unread)} prefetch={false}>
              다음 쪽 →
            </Link>
          ) : null}
        </p>
      ) : null}
    </>
  );
}
