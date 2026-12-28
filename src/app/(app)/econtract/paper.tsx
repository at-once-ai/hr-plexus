import { type Changes, type Content, type Kind, renderClauses } from "@/modules/econtract/client";

// 계약서 본문. 채운 칸과 빈 칸을 구분해 보여 준다. 빈 칸은 색만으로 알리지 않고 글자로도 읽힌다.
export function ContractPaper({
  title,
  content,
  values,
  kind,
  marks = true,
  numbered = true,
  viewer,
  changes,
}: {
  title: string;
  content: Content;
  values: Record<string, string>;
  kind?: Kind;
  // 칸 표시. 요청한 뒤의 계약서에는 하지 않는다.
  marks?: boolean;
  numbered?: boolean;
  // 본 사람과 시각. 화면을 찍어 옮기면 누가 봤는지 남는다(U3).
  viewer?: string;
  // 이 계약에서 고친 조항. HR과 회사 서명자에게만 넘긴다.
  changes?: Changes | null;
}) {
  return (
    <article className="contract-paper">
      <h3>{title}</h3>
      {renderClauses(content, values, kind).map((clause, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 조항은 순서로만 구분된다.
        <section key={i}>
          <h4>
            {numbered ? `제${i + 1}조 (${clause.title})` : clause.title}
            {changes?.clauses[i] && (
              <span className="badge warning">
                {changes.clauses[i] === "added" ? "추가한 조항" : "고친 조항"}
              </span>
            )}
          </h4>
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
      {changes && changes.removed.length > 0 && (
        <p className="contract-removed">서식에서 뺀 조항: {changes.removed.join(", ")}</p>
      )}
      {viewer && <p className="contract-viewer">열람 {viewer}</p>}
    </article>
  );
}
