import Link from "next/link";
import { viewPosting } from "@/modules/ats";
import { PostingForm } from "../../forms";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";

export default async function EditPostingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadAts((tx) => viewPosting(tx, id));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const p = result.value;
  const editable = p.canWrite && (p.status === "draft" || p.status === "published");
  return (
    <>
      <p className="back">
        <Link href={`/ats/${p.id}`}>← 공고 보기</Link>
      </p>
      <section className="panel" aria-labelledby="edit-heading">
        <h1 id="edit-heading">공고 고치기</h1>
        {editable ? (
          <>
            {p.status === "published" ? (
              <p className="muted">
                조직 {p.orgName}, 직무 {p.jobName ?? "없음"}. 게시한 뒤에는 조직과 직무를 바꿀 수
                없습니다.
              </p>
            ) : null}
            <PostingForm
              posting={{ id: p.id, version: p.version, published: p.status === "published" }}
              orgId={p.orgId}
              jobCodeId={p.jobCodeId}
              content={p.content}
              options={p.options}
              shared={
                p.status === "published" && p.sharedOutdated
                  ? { brandVersion: p.brand.version }
                  : undefined
              }
            />
          </>
        ) : (
          <p className="alert">이 공고는 고칠 수 없습니다. 마감했거나 수정 권한이 없습니다.</p>
        )}
      </section>
    </>
  );
}
