import Link from "next/link";
import { viewPosting } from "@/modules/ats";
import {
  EMPLOYMENT_TYPES,
  FIELD_USES,
  FORM_FIELD_KEYS,
  FORM_FIELDS,
  POSTING_STATUS,
} from "@/modules/ats/client";
import { formatAt, loadShell } from "../../shell";
import { DeleteDraftForm, StepForm } from "../forms";
import { loadAts } from "../view";

const DONE: Record<string, string> = {
  saved: "공고를 저장했습니다.",
  unlinked:
    "공고를 저장했습니다. 조직이나 직무가 결원과 다르거나 결원이 그사이 바뀌어 정원 계획과는 잇지 않았습니다.",
  publish: "공고를 게시했습니다.",
  close: "접수를 마감했습니다.",
  end: "공고를 종료했습니다.",
};
const KINDS = { publish: "게시", edit: "수정", close: "마감", end: "종료" } as const;

function Lines({ title, items }: { title: string; items: string[] }) {
  return items.length > 0 ? (
    <>
      <h4>{title}</h4>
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
      <h4>{title}</h4>
      <p className="helpdesk-text">{value}</p>
    </>
  ) : null;
}

export default async function PostingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { id } = await params;
  const { done } = await searchParams;
  const result = await loadAts((tx) => viewPosting(tx, id));
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const p = result.value;
  const { timezone } = await loadShell();
  const c = p.content;
  const target = { id: p.id, version: p.version };
  const step = { draft: "publish", published: "close", closed: "end", ended: null } as const;
  const next = step[p.status];
  return (
    <>
      <p>
        <Link href="/ats">← 공고 목록</Link>
      </p>
      {done && Object.hasOwn(DONE, done) ? (
        <p className="alert success" role="status">
          {DONE[done]}
        </p>
      ) : null}

      <section className="panel" aria-labelledby="posting-heading">
        <h2 id="posting-heading">
          {c.title}{" "}
          <span className={POSTING_STATUS[p.status].badge}>{POSTING_STATUS[p.status].label}</span>
        </h2>
        <p className="muted">
          {p.orgName} · {p.jobName ?? "직무 없음"}
        </p>
        {p.status === "published" ? (
          <p className="alert info">
            아직 외부에는 보이지 않습니다. 지원자가 보는 채용 페이지는 다음 개발 단계에서 열립니다.
          </p>
        ) : null}
        {p.overdue ? (
          <p className="alert warning">
            접수 마감일이 지났습니다. 접수를 마감하거나 날짜를 고쳐 주세요.
          </p>
        ) : null}
        {p.canWrite && (p.status === "draft" || p.status === "published") ? (
          <p>
            <Link className="btn secondary" href={`/ats/${p.id}/edit`}>
              공고 고치기
            </Link>
          </p>
        ) : null}
      </section>

      {p.status === "draft" || p.status === "published" ? (
        <section className="panel" aria-labelledby="wording-heading">
          <h2 id="wording-heading">다시 볼 표현</h2>
          {p.wording.length === 0 ? (
            <p>정해진 규칙에 걸린 표현이 없습니다.</p>
          ) : (
            <ul className="summary">
              {p.wording.map((w) => (
                <li key={w.key}>
                  <span className="badge warning">{w.label}</span>{" "}
                  {w.found.map((f) => `"${f}"`).join(", ")}
                  <div className="muted">{w.why}</div>
                </li>
              ))}
            </ul>
          )}
          <p className="field-help">
            자주 문제가 되는 낱말만 찾습니다. 법 위반인지 판정하지 않으며, 걸린 표현이 없어도 직접
            확인해 주세요.
          </p>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="preview-heading">
        <h2 id="preview-heading">지원자에게 보일 내용</h2>
        <h3>{c.title}</h3>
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
        <h4>지원서</h4>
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
        <h4>지원자 정보 보관</h4>
        <p>
          채용 여부가 확정된 날부터 {p.retentionDays}일 동안 보관한 뒤 삭제합니다. 온라인으로 낸
          서류는 따로 돌려드리지 않습니다.
        </p>
        <p className="field-help">보관 안내 문구는 시험용이며 출시 전에 법무 확인을 받습니다.</p>
      </section>

      {p.canWrite && next ? (
        <section className="panel" aria-labelledby="step-heading">
          <h2 id="step-heading">다음 단계</h2>
          {next === "publish" && p.missing.length > 0 ? (
            <p className="alert warning">게시하려면 {p.missing.join(", ")}을(를) 채워 주세요.</p>
          ) : (
            <StepForm key={next} {...target} step={next} retentionDays={p.retentionDays} />
          )}
          {p.status === "draft" ? <DeleteDraftForm {...target} /> : null}
        </section>
      ) : null}

      {p.history.length > 0 ? (
        <section className="panel" aria-labelledby="history-heading">
          <h2 id="history-heading">변경 이력</h2>
          <ul className="summary">
            {p.history.map((h) => (
              <li key={h.version}>
                <strong>{KINDS[h.kind]}</strong> {formatAt(h.at, timezone)}
                {h.reason ? <div>이유: {h.reason}</div> : null}
                {h.changes.length > 0 ? (
                  <details>
                    <summary>바뀐 내용: {h.changes.map((x) => x.label).join(", ")}</summary>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>항목</th>
                            <th>전</th>
                            <th>후</th>
                          </tr>
                        </thead>
                        <tbody>
                          {h.changes.map((x) => (
                            <tr key={x.label}>
                              <td className="nowrap">{x.label}</td>
                              <td className="helpdesk-text">{x.before}</td>
                              <td className="helpdesk-text">{x.after}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="field-help">처리한 사람은 시스템 관리자가 감사 로그에서 확인합니다.</p>
        </section>
      ) : null}
    </>
  );
}
