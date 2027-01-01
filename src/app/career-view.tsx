import type { ReactNode } from "react";
import {
  careerText,
  degreeText,
  EMPLOYMENT_TYPES,
  FIELD_USES,
  FORM_FIELD_KEYS,
  FORM_FIELDS,
  onBrand,
  type PostingContent,
  retentionText,
} from "@/modules/ats/client";
import { BrandScope } from "./career-brand";
import { type CareerSection, SectionView } from "./career-sections";

const ICONS = {
  type: "M3 8h18v12H3zM8 8V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v3M3 13h18",
  place:
    "M12 21s7-6.500 7-12a7 7 0 0 0-14 0c0 5.500 7 12 7 12ZM12 11.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z",
  people:
    "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-1a7 7 0 0 1 14 0v1M16 3.500a4 4 0 0 1 0 7.200M19 14.500a6 6 0 0 1 3 5.500v1",
  date: "M4 6h16v15H4zM4 10.500h16M8 3v4M16 3v4",
  career: "M4 20h16M4 16l5-5 4 3 7-8M15 6h5v5",
  degree: "M2 9l10-5 10 5-10 5zM6 11v5c3 3 9 3 12 0v-5M22 9v6",
} as const;

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

// 기본 그림. 글자색과 반대쪽으로만 밝기를 바꿔, 글자가 그림과 겹쳐도 대비가 줄지 않는다.
export function CoverArt({ preset, color }: { preset: number; color: string }) {
  const ink = onBrand(color) === "#ffffff" ? "#000000" : "#ffffff";
  return (
    <svg
      className="career-art"
      viewBox="0 0 1000 300"
      preserveAspectRatio="xMaxYMid slice"
      aria-hidden="true"
    >
      <rect width="1000" height="300" fill={color} />
      {preset === 1 ? (
        <g fill={ink}>
          <circle cx="850" cy="60" r="230" opacity=".12" />
          <circle cx="700" cy="270" r="150" opacity=".12" />
          <circle cx="930" cy="250" r="95" opacity=".18" />
        </g>
      ) : preset === 2 ? (
        <g fill={ink}>
          {[30, 67, 104, 141, 28, 65, 102, 139, 26].map((h, i) => (
            <rect
              key={`${h}`}
              x={560 + i * 50}
              y={210 - h}
              width="34"
              height="300"
              rx="7"
              opacity={0.1 + i * 0.02}
            />
          ))}
        </g>
      ) : (
        <g fill="none" stroke={ink} strokeWidth="26">
          {[0, 1, 2, 3, 4].map((n) => (
            <path
              key={n}
              opacity={0.09 + n * 0.035}
              d={`M${380 + n * 70} 330C${560 + n * 60} 260 ${620 + n * 50} 90 1040 ${-30 + n * 62}`}
            />
          ))}
        </g>
      )}
    </svg>
  );
}

export function CareerHead({
  company,
  logo,
  children,
}: {
  company: string;
  logo: string | null;
  children?: ReactNode;
}) {
  return (
    <div className="career-head">
      {logo ? (
        // biome-ignore lint/performance/noImgElement: 이미 줄여 저장한 그림이라 다시 줄이지 않는다
        <img src={logo} alt="" />
      ) : null}
      <strong>{company}</strong>
      {children}
    </div>
  );
}

const dateText = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return `${year}년 ${month}월 ${day}일`;
};

// 지원자가 보는 공고. HR의 미리 보기와 채용 페이지가 같은 화면을 쓴다.
// links가 없으면 미리 보기다. 누를 수 있는 것과 쪽 제목(h1)을 두지 않는다.
export function CareerView({
  company,
  color,
  logo,
  cover,
  content: c,
  sections,
  flow,
  retentionDays,
  links,
}: {
  company: string;
  color: string;
  logo: string | null;
  cover: { preset: number; src: string | null };
  content: PostingContent;
  sections: CareerSection[];
  flow: string[];
  retentionDays: number;
  links?: { list: string; apply: string };
}) {
  const Title = links ? "h1" : "p";
  const Head = links ? "h2" : "h3";
  const lines = (title: string, items: string[]) =>
    items.length > 0 ? (
      <section>
        <Head>{title}</Head>
        <ul className="career-lines">
          {items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 순서가 바뀌지 않는 읽기 전용 목록
            <li key={i}>{item}</li>
          ))}
        </ul>
      </section>
    ) : null;
  const text = (title: string, value: string) =>
    value ? (
      <section>
        <Head>{title}</Head>
        <p className="helpdesk-text">{value}</p>
      </section>
    ) : null;
  const criteria = (
    [
      ["career", "경력", careerText(c.criteria)],
      ["degree", "학력", degreeText(c.criteria)],
    ] as const
  ).filter(([, , value]) => value);
  const show = (...keys: CareerSection["key"][]) =>
    sections
      .filter((s) => keys.includes(s.key))
      .map((s) => <SectionView key={s.key} section={s} heading={(x) => <Head>{x}</Head>} />);
  return (
    <BrandScope color={color} className="career-view">
      <CareerHead company={company} logo={logo}>
        {links ? <a href={links.list}>다른 공고 보기</a> : null}
      </CareerHead>
      <div className={cover.src ? "career-hero photo" : "career-hero"}>
        {cover.src ? (
          // biome-ignore lint/performance/noImgElement: 이미 줄여 저장한 그림이라 다시 줄이지 않는다
          <img className="career-art" src={cover.src} alt="" />
        ) : (
          <CoverArt preset={cover.preset} color={color} />
        )}
        <div className="career-hero-text">
          <Title className="career-title">{c.title}</Title>
          {c.tagline ? <p>{c.tagline}</p> : null}
        </div>
      </div>
      <dl className={criteria.length > 0 ? "career-facts many" : "career-facts"}>
        <div>
          <Icon name="type" />
          <dt>고용 형태</dt>
          <dd>{EMPLOYMENT_TYPES[c.employmentType]}</dd>
        </div>
        <div>
          <Icon name="place" />
          <dt>근무지</dt>
          <dd>{c.workLocation || "아직 적지 않음"}</dd>
        </div>
        <div>
          <Icon name="people" />
          <dt>모집 인원</dt>
          <dd>{c.headcount}명</dd>
        </div>
        <div>
          <Icon name="date" />
          <dt>접수 마감</dt>
          <dd>{c.closesOn ? dateText(c.closesOn) : "채용할 때까지"}</dd>
        </div>
        {criteria.map(([name, label, value]) => (
          <div key={name}>
            <Icon name={name} />
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="career-body">
        <div className="career-main">
          {show("company", "team")}
          {text("직무 소개", c.summary)}
          {lines("이런 일을 해요", c.responsibilities)}
          {lines("이런 분을 찾아요", c.requirements)}
          {lines("이런 경험이 있으면 더 좋아요", c.preferred)}
          {text("근로조건", c.conditions)}
          {show("benefits")}
          {show("space")}
          {flow.length > 0 || c.process ? (
            <section>
              <Head>전형 절차</Head>
              {flow.length > 0 ? (
                <ol className="career-steps">
                  {flow.map((name, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 순서가 바뀌지 않는 읽기 전용 목록
                    <li key={i}>
                      <small>{i + 1}단계</small> <b>{name}</b>
                    </li>
                  ))}
                </ol>
              ) : null}
              {c.process ? <p className="helpdesk-text">{c.process}</p> : null}
            </section>
          ) : null}
          <section>
            <Head>지원서 항목</Head>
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
          </section>
          <section>
            <Head>지원자 정보 보관</Head>
            <p>
              채용 여부가 확정된 날부터 {retentionText(retentionDays)} 동안 보관한 뒤 삭제합니다.
              온라인으로 낸 서류는 따로 돌려드리지 않습니다.
            </p>
          </section>
        </div>
        <aside className="career-apply" aria-label="지원 안내">
          <strong>지원해 보세요</strong>
          <p className="muted">
            회원 가입 없이 지원합니다.
            {c.form.attachments === "required" ? " 첨부 파일(PDF)이 필요합니다." : ""}
          </p>
          {links ? (
            <a className="career-go" href={links.apply}>
              지원서 쓰기
            </a>
          ) : (
            <span className="career-go">지원서 쓰기</span>
          )}
        </aside>
      </div>
    </BrandScope>
  );
}
