import type { ReactNode } from "react";
import {
  type Benefit,
  type PhotoSection,
  SECTIONS,
  type shownSections,
} from "@/modules/ats/client";
import { BENEFIT_ICONS } from "./benefit-icons";

export type CareerSection = ReturnType<
  typeof shownSections<{ section: PhotoSection; caption: string; src: string }>
>[number];

export const BenefitMark = ({ icon }: { icon: Benefit["icon"] }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinejoin="round"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d={BENEFIT_ICONS[icon]} />
  </svg>
);

// 공고에 넣고 빼는 칸(2-3h-5 K1). 무엇을 보일지는 shownSections가 정한다.
export function SectionView({
  section: s,
  heading,
}: {
  section: CareerSection;
  heading: (title: string) => ReactNode;
}) {
  return (
    <section>
      {heading(SECTIONS[s.key])}
      {s.text ? <p className="helpdesk-text">{s.text}</p> : null}
      {s.benefits.length > 0 ? (
        <ul className="career-perks">
          {s.benefits.map((b, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 순서가 바뀌지 않는 읽기 전용 목록
            <li key={i}>
              <BenefitMark icon={b.icon} />
              <strong>{b.name}</strong>
              {b.detail ? <span>{b.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {s.photos.length > 0 ? (
        <div className={s.photos.length === 1 ? "career-photos one" : "career-photos"}>
          {s.photos.map((p) => (
            <figure key={p.src}>
              {/* biome-ignore lint/performance/noImgElement: 이미 줄여 저장한 그림이라 다시 줄이지 않는다 */}
              <img src={p.src} alt={p.caption} loading="lazy" />
              {p.caption ? <figcaption>{p.caption}</figcaption> : null}
            </figure>
          ))}
        </div>
      ) : null}
    </section>
  );
}
