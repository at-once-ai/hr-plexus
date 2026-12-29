import { retentionSetting } from "@/modules/ats";
import { retentionText } from "@/modules/ats/client";
import { CareerForm, RetentionForm } from "../forms";
import { loadAts } from "../view";

export default async function AtsSettingsPage() {
  const result = await loadAts((tx) => retentionSetting(tx));
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const { days, version, canEdit, career } = result.value;
  return (
    <>
      <section className="panel" aria-labelledby="career-heading">
        <h2 id="career-heading">
          채용 페이지{" "}
          <span className={career.open ? "badge success" : "badge"}>
            {career.open ? "열림" : "닫힘"}
          </span>
        </h2>
        <p>
          게시한 공고를 회사 밖에서 보고 지원하는 페이지입니다. 접수 마감일이 지난 공고는 자동으로
          보이지 않습니다.
        </p>
        {career.open ? (
          <p>
            <a href={`/careers/${career.slug}`} target="_blank" rel="noreferrer">
              채용 페이지 열기(새 창)
            </a>
          </p>
        ) : null}
        <p className="alert warning">
          시험 단계입니다. 자동 삭제 기능과 법무 확인이 끝나기 전에는 실제 지원자에게 알리지 마세요.
        </p>
        {!career.available ? (
          <p className="field-help">이 환경에서는 아직 채용 페이지를 열 수 없습니다.</p>
        ) : canEdit ? (
          <CareerForm key={version} slug={career.slug} open={career.open} version={version} />
        ) : (
          <p className="field-help">전사 범위 HR 담당자만 바꿀 수 있습니다.</p>
        )}
      </section>
      <section className="panel" aria-labelledby="retention-heading">
        <h2 id="retention-heading">지원자 정보 보관 기간</h2>
        <p>
          지금은 채용 여부를 확정한 날부터 <strong>{retentionText(days)}</strong> 동안 보관합니다.
          채용 여부를 확정하기 전에는 지원서를 지우지 않습니다.
        </p>
        <p className="muted">
          바꾸면 앞으로 게시하는 공고부터 적용됩니다. 이미 게시한 공고는 게시할 때 정한 기간을
          그대로 지킵니다. 기간이 지나면 자동으로 지우는 기능은 아직 없으며, 실제 지원을 받기 전에
          만듭니다.
        </p>
        {canEdit ? (
          <RetentionForm key={version} days={days} version={version} />
        ) : (
          <p className="field-help">전사 범위 HR 담당자만 바꿀 수 있습니다.</p>
        )}
      </section>
    </>
  );
}
