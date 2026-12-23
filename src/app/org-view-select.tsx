export function OrgViewSelect({
  canShowPeople,
  showPeople,
}: {
  canShowPeople: boolean;
  showPeople: boolean;
}) {
  return (
    <label>
      조직도 버전
      <select name="view" defaultValue={showPeople ? "people" : "basic"}>
        <option value="basic">기본 · 조직별 인원수</option>
        {canShowPeople && <option value="people">상세 · 이름·직책 포함</option>}
      </select>
    </label>
  );
}
