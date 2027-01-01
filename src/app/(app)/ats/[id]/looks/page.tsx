import Link from "next/link";
import { postingHead, viewPosting } from "@/modules/ats";
import { PostingAddress } from "../../address";
import { CoverEditor } from "../../looks-form";
import { PostingHead } from "../../posting-head";
import { previewOf } from "../../posting-view";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";

export default async function LooksPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadAts(async (tx) => ({
    head: await postingHead(tx, id),
    posting: await viewPosting(tx, id),
  }));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, posting: p } = result.value;
  const editable = p.canWrite && (p.status === "draft" || p.status === "published");
  return (
    <>
      <PostingHead head={head} tab="looks" />
      <p className="muted">
        제목과 한 줄 소개는 <Link href={`/ats/${id}/edit`}>공고 고치기</Link>에서, 로고·회사
        색·일하는 환경은 <Link href="/ats/settings">채용 설정</Link>에서 모든 공고에 함께 정합니다.
      </p>
      {editable ? (
        <>
          {p.status === "published" && p.career.open && !p.overdue ? (
            <PostingAddress path={`/careers/${p.career.slug}/${p.id}`} />
          ) : null}
          <CoverEditor id={p.id} version={p.cover.version} {...previewOf(p)} />
        </>
      ) : (
        <p className="alert">이 공고는 꾸밀 수 없습니다. 마감했거나 수정 권한이 없습니다.</p>
      )}
    </>
  );
}
