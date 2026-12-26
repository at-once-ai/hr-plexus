import { type Content, renderClauses } from "@/modules/econtract/client";

// 계약서 본문. 채운 칸과 빈 칸을 구분해 보여 준다. 빈 칸은 색만으로 알리지 않고 글자로도 읽힌다.
export function ContractPaper({
  title,
  content,
  values,
  marks = true,
  numbered = true,
  viewer,
}: {
  title: string;
  content: Content;
  values: Record<string, string>;
  // 칸 표시. 요청한 뒤의 계약서에는 하지 않는다.
  marks?: boolean;
  numbered?: boolean;
  // 본 사람과 시각. 화면을 찍어 옮기면 누가 봤는지 남는다(U3).
  viewer?: string;
}) {
  return (
    <article className="contract-paper">
      <h3>{title}</h3>
      {renderClauses(content, values).map((clause, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 조항은 순서로만 구분된다.
        <section key={i}>
          <h4>{numbered ? `제${i + 1}조 (${clause.title})` : clause.title}</h4>
          <p className="helpdesk-text">
            {clause.parts.map((part, j) =>
              "text" in part ? (
                part.text
              ) : part.empty ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: 같은 칸이 여러 번 나온다.
                <span key={j} className="contract-slot">
                  {part.field}
                  <span className="visually-hidden"> 칸 비어 있음</span>
                </span>
              ) : marks ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: 같은 칸이 여러 번 나온다.
                <span key={j} className="contract-slot filled">
                  {part.value}
                </span>
              ) : (
                part.value
              ),
            )}
          </p>
        </section>
      ))}
      {viewer && <p className="contract-viewer">열람 {viewer}</p>}
    </article>
  );
}
