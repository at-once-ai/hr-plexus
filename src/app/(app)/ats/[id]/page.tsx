import Link from "next/link";
import { postingHead, viewPosting } from "@/modules/ats";
import { CareerView } from "../../../career-view";
import { PostingAddress } from "../address";
import { DeleteDraftForm, StepForm } from "../forms";
import { PostingHead } from "../posting-head";
import { portalOf, previewOf } from "../posting-view";
import { AtsUnavailable } from "../unavailable";
import { loadAts } from "../view";

const DONE: Record<string, string> = {
  saved: "공고를 저장했습니다.",
  unlinked:
    "공고를 저장했습니다. 조직이나 직무가 결원과 다르거나 결원이 그사이 바뀌어 정원 계획과는 잇지 않았습니다.",
  publish: "공고를 게시했습니다.",
  close: "접수를 마감했습니다.",
  end: "공고를 종료했습니다.",
};

export default async function PostingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { id } = await params;
  const { done } = await searchParams;
  const result = await loadAts(async (tx) => ({
    head: await postingHead(tx, id),
    posting: await viewPosting(tx, id),
  }));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, posting: p } = result.value;
  const target = { id: p.id, version: p.version };
  const step = { draft: "publish", published: "close", closed: "end", ended: null } as const;
  const next = step[p.status];
  const portal = portalOf(p);
  return (
    <>
      <PostingHead head={head} tab="content" />
      {done && Object.hasOwn(DONE, done) ? (
        <p className="alert success" role="status">
          {DONE[done]}
        </p>
      ) : null}

      {p.status === "published" ? (
        <p className="alert info">
          {p.career.open ? (
            p.overdue ? (
              "채용 페이지에서 내려갔습니다."
            ) : (
              "채용 페이지에 보입니다."
            )
          ) : (
            <>
              채용 페이지가 닫혀 있어 외부에는 보이지 않습니다.{" "}
              {p.career.available ? (
                <Link href="/ats/settings">채용 설정에서 열기</Link>
              ) : (
                "이 환경에서는 아직 열 수 없습니다."
              )}
            </>
          )}
        </p>
      ) : null}
      {portal ? <PostingAddress portal={portal} /> : null}
      {p.overdue ? (
        <p className="alert warning">
          접수 마감일이 지났습니다. 접수를 마감하거나 날짜를 고쳐 주세요. 잡포털에 올린 공고가
          있으면 그쪽도 확인해 주세요.
        </p>
      ) : null}

      {p.status === "draft" || p.status === "published" ? (
        <section className="panel" aria-labelledby="wording-heading">
          <h2 id="wording-heading">다시 볼 표현</h2>
          {p.wording.length === 0 ? (
            <p>정해진 규칙에 걸린 표현이 없습니다.</p>
          ) : (
            <ul className="summary">
              {p.wording.map((w) => (
                <li key={w.key}>
                  <span className="badge warning">{w.label}</span>{" "}
                  {w.found.map((f) => `"${f}"`).join(", ")}
                  <div className="muted">{w.why}</div>
                </li>
              ))}
            </ul>
          )}
          <p className="field-help">
            자주 문제가 되는 낱말만 찾습니다. 법 위반인지 판정하지 않으며, 걸린 표현이 없어도 직접
            확인해 주세요.
          </p>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="preview-heading">
        <h2 id="preview-heading">지원자에게 보일 내용</h2>
        <div className="career-frame">
          <CareerView {...previewOf(p)} />
        </div>
        <p className="field-help">보관 안내 문구는 시험용이며 출시 전에 법무 확인을 받습니다.</p>
      </section>

      {p.canWrite && next ? (
        <section className="panel" aria-labelledby="step-heading">
          <h2 id="step-heading">다음 단계</h2>
          {next === "publish" && p.missing.length > 0 ? (
            <p className="alert warning">게시하려면 {p.missing.join(", ")}을(를) 채워 주세요.</p>
          ) : next === "end" && (head.todo?.untold ?? 0) > 0 ? (
            <p className="alert warning">
              결과를 알리지 않은 지원자가 {head.todo?.untold}명 있어 종료할 수 없습니다. 모두의
              결과를 정한 뒤 <Link href={`/ats/${p.id}/notices`}>안내 메일</Link>에서 알리거나 직접
              알렸음으로 기록해 주세요.
            </p>
          ) : (
            <StepForm
              key={next}
              {...target}
              step={next}
              retentionDays={p.retentionDays}
              brandVersion={p.brand.version}
            />
          )}
          {p.status === "draft" ? <DeleteDraftForm {...target} /> : null}
        </section>
      ) : null}
    </>
  );
}
