import {
  type Area,
  areaOf,
  isExternalKind,
  isSoloKind,
  KINDS,
  type Kind,
  TEMPLATE_KINDS,
} from "@/modules/econtract/client";

// 회사 서식을 먼저, 앱이 제공하는 기본 서식을 다음에 보여 준다.
export function TemplateList({
  area = "hr",
  rows,
  href,
  action,
  internal = false,
}: {
  area?: Area;
  rows: { id: string; kind: Kind; name: string; revision: number }[];
  href: (ref: string) => string;
  action: string;
  // 외부인과 맺는 서식을 뺀다. 일괄 등록은 직원만 된다.
  internal?: boolean;
}) {
  const shown = rows.filter((row) => !internal || !isExternalKind(row.kind));
  const kinds = TEMPLATE_KINDS.filter(
    (kind) => areaOf(kind) === area && (!internal || !isExternalKind(kind)),
  );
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
            area === "hr" && isExternalKind(kind)
              ? "앱에서 제공 · 외부인과 계약"
              : isSoloKind(kind)
                ? "앱에서 제공 · 직원 단독 서명"
                : "앱에서 제공",
          ),
        )}
      </ul>
      <p className="hint">
        기본 서식은 시험용 초안입니다. 실제로 쓰기 전에{" "}
        {area === "business" ? "변호사" : "노무사나 변호사"}의 확인이 필요합니다.
      </p>
    </>
  );
}
