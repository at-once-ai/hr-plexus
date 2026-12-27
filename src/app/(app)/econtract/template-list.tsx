import { isExternalKind, KINDS, type Kind } from "@/modules/econtract/client";

// 회사 서식을 먼저, 앱이 제공하는 기본 서식을 다음에 보여 준다.
export function TemplateList({
  rows,
  href,
  action,
  internal = false,
}: {
  rows: { id: string; kind: Kind; name: string; revision: number }[];
  href: (ref: string) => string;
  action: string;
  // 외부인과 맺는 서식을 뺀다. 일괄 등록은 직원만 된다.
  internal?: boolean;
}) {
  const shown = rows.filter((row) => !internal || !isExternalKind(row.kind));
  const kinds = (Object.keys(KINDS) as Kind[]).filter((kind) => !internal || !isExternalKind(kind));
  const card = (ref: string, name: string, note: string) => (
    <li key={ref}>
      <a href={href(ref)}>
        <strong>{name}</strong>
        <span>{note}</span>
        <span>{action} →</span>
      </a>
    </li>
  );
  return (
    <>
      {shown.length > 0 && (
        <>
          <h3>우리 회사 서식</h3>
          <ul className="link-list module-cards contract-templates">
            {shown.map((row) => card(row.id, row.name, `${KINDS[row.kind]} · ${row.revision}판`))}
          </ul>
        </>
      )}
      <h3>기본 서식</h3>
      <ul className="link-list module-cards contract-templates">
        {kinds.map((kind) =>
          card(
            kind,
            KINDS[kind],
            isExternalKind(kind) ? "앱에서 제공 · 외부인과 계약" : "앱에서 제공",
          ),
        )}
      </ul>
      <p className="hint">
        기본 서식은 시험용 초안입니다. 실제로 쓰기 전에 노무사나 변호사의 확인이 필요합니다.
      </p>
    </>
  );
}
