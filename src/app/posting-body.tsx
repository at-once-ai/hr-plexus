import {
  EMPLOYMENT_TYPES,
  FIELD_USES,
  FORM_FIELD_KEYS,
  FORM_FIELDS,
  type PostingContent,
  retentionText,
} from "@/modules/ats/client";

function Lines({ title, items }: { title: string; items: string[] }) {
  return items.length > 0 ? (
    <>
      <h3>{title}</h3>
      <ul>
        {items.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 순서가 바뀌지 않는 읽기 전용 목록
          <li key={i}>{item}</li>
        ))}
      </ul>
    </>
  ) : null;
}

function Text({ title, value }: { title: string; value: string }) {
  return value ? (
    <>
      <h3>{title}</h3>
      <p className="helpdesk-text">{value}</p>
    </>
  ) : null;
}

// 지원자가 보는 공고 내용. HR의 미리 보기와 채용 페이지가 같은 화면을 쓴다.
export function PostingBody({
  content: c,
  retentionDays,
}: {
  content: PostingContent;
  retentionDays: number;
}) {
  return (
    <>
      <dl className="workspace-facts">
        <div>
          <dt>고용 형태</dt>
          <dd>{EMPLOYMENT_TYPES[c.employmentType]}</dd>
        </div>
        <div>
          <dt>모집 인원</dt>
          <dd>{c.headcount}명</dd>
        </div>
        <div>
          <dt>근무지</dt>
          <dd>{c.workLocation || "아직 적지 않음"}</dd>
        </div>
        <div>
          <dt>접수 마감</dt>
          <dd>{c.closesOn ?? "채용할 때까지"}</dd>
        </div>
      </dl>
      <Text title="직무 소개" value={c.summary} />
      <Lines title="주요 업무" items={c.responsibilities} />
      <Lines title="자격요건" items={c.requirements} />
      <Lines title="우대사항" items={c.preferred} />
      <Text title="근로조건" value={c.conditions} />
      <Text title="전형 절차" value={c.process} />
      <h3>지원서 항목</h3>
      <ul>
        <li>이름, 이메일, 휴대폰 (필수)</li>
        {FORM_FIELD_KEYS.filter((key) => c.form[key] !== "off").map((key) => (
          <li key={key}>
            {FORM_FIELDS[key]} ({FIELD_USES[c.form[key]]})
          </li>
        ))}
        {c.form.questions.map((q, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 순서가 바뀌지 않는 읽기 전용 목록
          <li key={i}>
            {q.label} ({q.required ? "필수" : "선택"}, {q.long ? "긴 답" : "짧은 답"})
          </li>
        ))}
      </ul>
      <h3>지원자 정보 보관</h3>
      <p>
        채용 여부가 확정된 날부터 {retentionText(retentionDays)} 동안 보관한 뒤 삭제합니다.
        온라인으로 낸 서류는 따로 돌려드리지 않습니다.
      </p>
    </>
  );
}
