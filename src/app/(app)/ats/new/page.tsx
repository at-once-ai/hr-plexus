import Link from "next/link";
import { newPosting } from "@/modules/ats";
import { PostingForm } from "../forms";
import { AtsUnavailable } from "../unavailable";
import { loadAts } from "../view";

const one = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : undefined;

export default async function NewPostingPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string | string[]; job?: string | string[] }>;
}) {
  const params = await searchParams;
  const result = await loadAts((tx) =>
    newPosting(tx, { planId: one(params.plan), jobCodeId: one(params.job) }),
  );
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const view = result.value;
  return (
    <>
      <p className="back">
        <Link href="/ats">← 공고 목록</Link>
      </p>
      <section className="panel" aria-labelledby="new-heading">
        <h1 id="new-heading">새 공고</h1>
        {view.planMissing ? (
          <p className="alert warning">
            선택한 결원이 채워졌거나 바뀌어 빈 공고로 시작합니다. 목록에서 다시 확인해 주세요.
          </p>
        ) : null}
        {view.planId || view.fromProfile ? (
          <p className="alert info">
            {view.planId ? "결원의 조직과 인원을 채웠습니다. " : ""}
            {view.fromProfile ? "게시된 직무기술서의 내용을 가져왔습니다. " : ""}
            공고에 맞게 고쳐 주세요.
          </p>
        ) : null}
        {view.planId ? null : (
          <form method="get" className="inline-form">
            <label>
              직무기술서에서 가져오기
              <select name="job" defaultValue={view.jobCodeId ?? ""}>
                <option value="">직무를 선택하세요</option>
                {view.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name} ({j.code})
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="secondary">
              가져오기
            </button>
            <span className="field-help">아래에 적은 내용은 지워집니다.</span>
          </form>
        )}
        {view.jobCodeId && !view.fromProfile ? (
          <p className="muted">이 직무에는 게시된 직무기술서가 없어 문구는 비어 있습니다.</p>
        ) : null}
        <PostingForm
          key={`${view.planId}-${view.jobCodeId}`}
          orgId={view.orgId}
          jobCodeId={view.jobCodeId}
          planId={view.planId}
          content={view.content}
          options={{ orgs: view.orgs, jobs: view.jobs }}
        />
      </section>
    </>
  );
}
