import Link from "next/link";
import { editable, recordCards, SECTIONS, sectionNeedsReveal, sectionOf } from "@/modules/hris";
import { STATUS_LABELS } from "../../../hr/options";
import { CardEditor } from "../../editor";
import { cardView, UNAVAILABLE } from "../../view";

export default async function CardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ reveal?: string }>;
}) {
  const { id } = await params;
  const { reveal: raw } = await searchParams;
  const data = await cardView((tx) => recordCards.card(tx, id, raw ? sectionOf(raw) : undefined));
  if (!data) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <div className="workspace-profile">
      <aside className="panel profile-summary">
        <span className="profile-initial" aria-hidden="true">
          {data.employee.name.slice(0, 1)}
        </span>
        <h2>{data.employee.name}</h2>
        <p>{data.employee.empNo}</p>
        <p>
          {data.employee.org} · {data.employee.hireDate} 입사 ·{" "}
          {STATUS_LABELS[data.employee.status]}
        </p>
        {data.hr && <Link href={`/hris/cards/${id}/history`}>변경 이력</Link>}
        <p className="hint">
          수집하지 않는 항목은 표시하지 않습니다. 전체 보기를 끝내면 마스킹으로 돌아가세요.
        </p>
      </aside>
      <div className="profile-sections">
        {data.sections.map((block) => {
          const fields = Object.entries(SECTIONS[block.section].fields).filter(
            ([f]) => data.settings.enabled[`${block.section}.${f}`],
          );
          if (!fields.length) return null;
          const sensitive = sectionNeedsReveal(block.section, data.settings.enabled);
          const requestable = block.section === "family" || block.section === "bank";
          const canRequest =
            data.own &&
            requestable &&
            block.revealed &&
            editable(data.settings.enabled, block.section);
          return (
            <section className="panel" key={block.section}>
              <h2>{SECTIONS[block.section].label}</h2>
              {sensitive && (
                <Link href={block.revealed ? `/hris/cards/${id}` : `?reveal=${block.section}`}>
                  {block.revealed ? "마스킹으로 돌아가기" : "전체 보기"}
                </Link>
              )}
              {block.rows.map((row) => (
                <dl key={row.id} className="workspace-facts">
                  {fields.map(([f, label]) => (
                    <div key={f}>
                      <dt>{label}</dt>
                      <dd>{row[f] || "-"}</dd>
                    </div>
                  ))}
                </dl>
              ))}
              {!block.rows.length && <p>등록된 정보가 없습니다.</p>}
              {(block.canEdit || canRequest) && (
                <details>
                  <summary>{block.canEdit ? "직접 수정" : "변경 요청"}</summary>
                  <CardEditor
                    key={`${block.section}-${block.version}-${data.settings.version}`}
                    employee={id}
                    section={block.section}
                    version={block.version}
                    initial={block.rows}
                    settings={data.settings.enabled}
                    hr={block.canEdit}
                  />
                </details>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
