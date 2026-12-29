import { retentionSetting } from "@/modules/ats";
import { RetentionForm } from "../forms";
import { loadAts } from "../view";

export default async function AtsSettingsPage() {
  const result = await loadAts((tx) => retentionSetting(tx));
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const { days, version, canEdit } = result.value;
  return (
    <section className="panel" aria-labelledby="retention-heading">
      <h2 id="retention-heading">지원자 정보 보관 기간</h2>
      <p>
        지금은 채용 여부를 확정한 날부터 <strong>{days}일</strong> 동안 보관합니다.
      </p>
      <p className="muted">
        바꾸면 앞으로 게시하는 공고부터 적용됩니다. 이미 게시한 공고는 게시할 때 정한 기간을 그대로
        지킵니다. 아직 지원자 정보를 받지 않으며, 기간이 지나면 자동으로 지우는 기능은 실제 지원을
        받기 전에 만듭니다.
      </p>
      {canEdit ? (
        <RetentionForm key={version} days={days} version={version} />
      ) : (
        <p className="field-help">전사 범위 HR 담당자만 바꿀 수 있습니다.</p>
      )}
    </section>
  );
}
