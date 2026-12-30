import Link from "next/link";
import { listApplicants } from "@/modules/ats";
import { STAGE_BADGE, STAGES, type Stage } from "@/modules/ats/client";
import { formatAt, loadShell } from "../../../shell";
import { loadAts } from "../../view";
import { MoveForm } from "./move-form";

export default async function ApplicantsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ stage?: string | string[]; page?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const result = await loadAts((tx) =>
    listApplicants(tx, id, { stage: String(query.stage ?? ""), page: Number(query.page ?? 1) }),
  );
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const view = result.value;
  const { timezone } = await loadShell();
  const base = `/ats/${view.posting.id}/applicants`;
  const link = (stage: Stage | null, page = 1) => {
    const q = new URLSearchParams();
    if (stage) q.set("stage", stage);
    if (page > 1) q.set("page", String(page));
    return q.size > 0 ? `${base}?${q}` : base;
  };
  return (
    <>
      <p>
        <Link href={`/ats/${view.posting.id}`}>← 공고: {view.posting.title}</Link>
      </p>
      <section className="panel" aria-labelledby="applicants-heading">
        <h2 id="applicants-heading">지원자 {view.total}명</h2>
        <nav className="stage-filter" aria-label="단계별로 보기">
          <Link href={link(null)} prefetch={false} aria-current={view.stage ? undefined : "page"}>
            전체 {view.total}
          </Link>
          {(Object.keys(STAGES) as Stage[]).map((key) => (
            <Link
              key={key}
              href={link(key)}
              prefetch={false}
              aria-current={view.stage === key ? "page" : undefined}
            >
              {STAGES[key]} {view.byStage[key] ?? 0}
            </Link>
          ))}
        </nav>
        {/* 쪽을 넘기면 양식을 비우고, 다 옮겨 쪽 번호가 줄어들 때는 안내를 남긴다. */}
        <MoveForm
          key={`${view.stage}-${query.page}`}
          postingId={view.posting.id}
          targets={view.applicants}
        >
          {view.applicants.length === 0 ? (
            <p className="empty">
              {view.total === 0
                ? "아직 접수한 지원자가 없습니다."
                : "이 단계의 지원자가 없습니다. 다른 단계를 골라 보세요."}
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
                        <Link href={`${base}/${a.id}`} prefetch={false}>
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
              <Link href={link(view.stage, view.page - 1)} prefetch={false}>
                ← 앞 쪽
              </Link>
            ) : null}{" "}
            {view.page} / {view.pages}쪽{" "}
            {view.page < view.pages ? (
              <Link href={link(view.stage, view.page + 1)} prefetch={false}>
                다음 쪽 →
              </Link>
            ) : null}
          </p>
        ) : null}
        <p className="field-help">
          접수한 지원서는 늦게 읽어도 지워지지 않습니다. 보관 기간은 합격이나 불합격을 정한 날부터
          셉니다.
        </p>
      </section>
    </>
  );
}
