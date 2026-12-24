import type { RegulationReference } from "@/modules/helpdesk/client";

// 원문과 떨어지지 않게 조항 바로 옆에 둔다. 출처는 일반 텍스트이며 링크로 만들지 않는다.
export function SourceReference({
  reference,
}: {
  reference: Omit<RegulationReference, "kind"> & { kind: RegulationReference["kind"] | "template" };
}) {
  const law = reference.kind === "law_reference";
  return (
    <div className="source-reference">
      <p>
        <span className={law ? "badge warning" : "badge"}>
          {law ? "법령 참고자료" : reference.kind === "template" ? "미채택 서식" : "회사 규정"}
        </span>
        {law && " 회사 규정이 아닙니다. 적용 조건을 먼저 확인하세요."}
      </p>
      <dl>
        {reference.applicability && (
          <div>
            <dt>적용 조건</dt>
            <dd className="helpdesk-text">{reference.applicability}</dd>
          </div>
        )}
        {reference.source && (
          <div>
            <dt>출처</dt>
            <dd>{reference.source}</dd>
          </div>
        )}
        {reference.reviewedOn && (
          <div>
            <dt>검토일</dt>
            <dd>
              {reference.reviewedOn}
              {law && " · 이후 개정 여부는 확인되지 않았습니다."}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}
