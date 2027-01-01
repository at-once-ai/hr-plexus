import {
  type ApplicationForm,
  CAREER_YEARS,
  type Criteria,
  careerText,
  degreeText,
  FORM_FIELDS,
  GRADUATIONS,
  LAST_DEGREES,
} from "@/modules/ats/client";

type Texts = Record<"career" | "education" | "coverLetter", string> & {
  careerYears?: string;
  degree?: string;
  graduation?: string;
  answers: { label: string; value: string }[];
};
type Row = { label: string; value: string; asked?: string; picked?: string; given?: boolean };
type File = {
  no: number;
  name: string;
  omitted: string[];
  pages: { width: number; height: number }[];
};

// 지원서 답변과 첨부. 맡은 HR과 배정된 면접관 화면이 함께 쓴다.
export function ApplicationBody({
  id,
  form,
  criteria,
  answers,
  files,
  ask,
}: {
  id: string;
  form: ApplicationForm | null;
  // 낼 때 본 공고의 조건. 2-3h-6 전의 공고에는 없다.
  criteria: Criteria | null;
  answers: Texts;
  files: File[];
  // 그림으로 바꾸면서 빠진 내용이 있을 때 할 일
  ask: string;
}) {
  // 조건과 답을 나란히 보여 주기만 하고, 맞는지는 담당자가 판단한다(L4).
  const picks: Record<string, Pick<Row, "asked" | "picked" | "given">> = {
    career: {
      asked: criteria ? careerText(criteria) : "",
      given: answers.careerYears !== undefined,
      picked: CAREER_YEARS[answers.careerYears ?? ""],
    },
    education: {
      asked: criteria ? degreeText(criteria) : "",
      given: answers.degree !== undefined,
      picked: [LAST_DEGREES[answers.degree ?? ""], GRADUATIONS[answers.graduation ?? ""]]
        .filter(Boolean)
        .join(", "),
    },
  };
  const texts: Row[] = [
    ...(["career", "education", "coverLetter"] as const)
      .filter((key) => answers[key] || picks[key]?.picked || (form && form[key] !== "off"))
      .map((key) => ({ label: FORM_FIELDS[key], value: answers[key], ...picks[key] })),
    ...answers.answers,
  ];
  return (
    <>
      <section className="panel" aria-labelledby="answers-heading">
        <h2 id="answers-heading">지원서</h2>
        {texts.length === 0 ? <p className="empty">따로 적은 내용이 없습니다.</p> : null}
        {texts.map((t, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 같은 질문이 있을 수 있고 순서가 바뀌지 않는다
          <div key={i}>
            <h3>{t.label}</h3>
            {t.asked || t.picked ? (
              <dl className="criteria-pair">
                {t.asked ? (
                  <div>
                    <dt>공고 조건</dt>
                    <dd>{t.asked}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>지원자</dt>
                  <dd>{t.picked || (t.given ? "고르지 않음" : "고르는 칸이 없던 지원서")}</dd>
                </div>
              </dl>
            ) : null}
            <p className="helpdesk-text">{t.value || "적지 않음"}</p>
          </div>
        ))}
      </section>

      <section className="panel" aria-labelledby="files-heading">
        <h2 id="files-heading">첨부 파일</h2>
        {files.length === 0 ? <p className="empty">첨부한 파일이 없습니다.</p> : null}
        {files.map((f, i) => (
          // 첫 파일은 바로 펼쳐 둔다. 펼친 파일은 연 것으로 기록된다.
          <details key={f.no} className="applicant-file" open={i === 0}>
            <summary>
              {f.name} ({f.pages.length}쪽)
            </summary>
            {f.omitted.length > 0 ? (
              <p className="alert warning">
                그림으로 바꾸면서 {f.omitted.join(", ")}은(는) 빠졌습니다. {ask}
              </p>
            ) : null}
            {f.pages.map((size, i) => (
              // biome-ignore lint/performance/noImgElement: 권한을 확인하고 저장하지 않는 그림이라 최적화 서버를 거치지 않는다
              <img
                // biome-ignore lint/suspicious/noArrayIndexKey: 쪽 순서가 곧 이름이다
                key={i}
                src={`/api/ats/page?id=${id}&file=${f.no}&page=${i + 1}`}
                width={size.width}
                height={size.height}
                loading="lazy"
                alt={`${f.name} ${i + 1}쪽`}
              />
            ))}
          </details>
        ))}
        {files.length > 0 ? (
          <p className="field-help">
            안전을 위해 쪽마다 그림으로 바꿔 보관합니다. 원본 파일은 없습니다.
          </p>
        ) : null}
      </section>
    </>
  );
}
