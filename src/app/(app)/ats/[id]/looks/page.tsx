import Link from "next/link";
import { postingHead, viewPosting } from "@/modules/ats";
import { PostingAddress } from "../../address";
import { CoverEditor, PhotoEditor } from "../../looks-form";
import { PostingHead } from "../../posting-head";
import { portalOf, previewOf, previewPhoto } from "../../posting-view";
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
  const portal = portalOf(p);
  const editable = p.canWrite && (p.status === "draft" || p.status === "published");
  return (
    <>
      <PostingHead head={head} tab="looks" />
      <p className="muted">
        제목, 소개 글, 보일 칸은 <Link href={`/ats/${id}/edit`}>공고 고치기</Link>에서, 로고·회사
        색·회사 소개·복지는 <Link href="/ats/settings">채용 설정</Link>에서 모든 공고에 함께
        정합니다.
      </p>
      {editable ? (
        <>
          {portal ? <PostingAddress portal={portal} /> : null}
          <CoverEditor id={p.id} version={p.cover.version} {...previewOf(p)}>
            <PhotoEditor
              id={p.id}
              version={p.cover.version}
              photos={p.photos.map((x) => ({ ...x, src: previewPhoto(x.id) }))}
              shown={p.content.sections}
            />
          </CoverEditor>
        </>
      ) : (
        <p className="alert">이 공고는 꾸밀 수 없습니다. 마감했거나 수정 권한이 없습니다.</p>
      )}
    </>
  );
}
