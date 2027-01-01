import { postingHead, stageEditor } from "@/modules/ats";
import { PostingHead } from "../../posting-head";
import { StageForm } from "../../stage-form";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";

export default async function StagesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadAts(async (tx) => ({
    head: await postingHead(tx, id),
    editor: await stageEditor(tx, id),
  }));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, editor } = result.value;
  return (
    <>
      <PostingHead head={head} tab="stages" />
      <section className="panel" aria-labelledby="stages-heading">
        <h2 id="stages-heading">전형 단계</h2>
        <p className="muted">
          이 공고에만 적용됩니다. 지원자 보드의 칸이 여기서 정한 순서대로 놓이고, 채용 페이지의 전형
          절차에도 단계 이름이 그대로 보입니다.
        </p>
        {head.status === "published" || head.status === "closed" ? (
          <p className="alert warning">
            이미 게시한 공고입니다. 전형을 바꾸면 지원자에게 알려야 합니다. 앱에서 알리는 기능은
            아직 없으니 직접 알려 주세요. 채용 페이지의 전형 절차는 저장하면 바로 바뀝니다.
          </p>
        ) : null}
        {head.status === "ended" ? (
          <p className="notice">종료한 공고의 전형 단계는 바꿀 수 없습니다.</p>
        ) : (
          <StageForm postingId={head.id} version={editor.version} stages={editor.stages} />
        )}
      </section>
    </>
  );
}
