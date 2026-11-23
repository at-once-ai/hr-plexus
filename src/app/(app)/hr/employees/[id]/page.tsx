import { getDb } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { AccessDeniedError, canSeeEmployee, todayOf, withSession } from "@/modules/auth";
import {
  employeeAsOf,
  employeeCorrections,
  employeeHistory,
  listCodes,
  loadOrgNames,
} from "@/modules/core-hr";
import { isSubscribed } from "@/modules/subscription";
import { ActionForm } from "../../../settings/forms";
import { formatAt, loadShell } from "../../../shell";
import { correctEmployeeAction, correctFactAction } from "../../actions";
import { codeOptions, orgOptions, STATUS_LABELS, STATUS_TONES } from "../../options";

export const dynamic = "force-dynamic";
export const metadata = { title: "사원 정보 · HR 플랫폼" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIMENSIONS: Record<string, string> = {
  status: "재직 상태",
  primary_org: "소속",
  grade: "직급",
  position: "직위",
  duty: "직책",
  employment_type: "고용형태",
  job: "직무",
  concurrent: "겸직",
};
const CODE_DIMS: Record<string, "grade" | "position" | "duty" | "employment_type" | "job"> = {
  grade: "grade",
  position: "position",
  duty: "duty",
  employment_type: "employment_type",
  job: "job",
};

// 사원 상세(1-2 E5·E8): 그날의 정보. HR 담당자에게는 정정용 확정 이력과 정정 이력,
// HRIS 구독 고객에게는 이력 타임라인을 보여 준다(PRD 4.1 v1.24).
export default async function EmployeePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ date?: string }>;
}) {
  const shell = await loadShell();
  const { id } = await params;
  const q = await searchParams;
  if (q.date && !isCalendarDate(q.date)) {
    return (
      <main className="page">
        <h1>조회 날짜 확인</h1>
        <p className="alert">달력에 있는 날짜를 입력하세요.</p>
      </main>
    );
  }
  if (!UUID.test(id)) {
    return (
      <main className="page">
        <h1>사원을 찾을 수 없습니다</h1>
      </main>
    );
  }
  const data = await withSession(getDb(), shell.session, async (tx) => {
    const today = await todayOf(tx);
    const date = q.date && isCalendarDate(q.date) ? q.date : today;
    const view = await employeeAsOf(tx, id, date);
    if (!view) return { date, view: null } as const;
    const hris = await isSubscribed(tx, "hris");
    const currentAccess = await canSeeEmployee(tx, id);
    const history = currentAccess && (hris || shell.hr) ? await employeeHistory(tx, id) : [];
    const codes = new Map((await listCodes(tx)).map((c) => [c.id, c.name]));
    const orgNames = await loadOrgNames(tx);
    const hrTools =
      currentAccess && shell.hr
        ? {
            corrections: await employeeCorrections(tx, id),
            orgs: await orgOptions(tx, today),
            codes: await codeOptions(tx, today),
          }
        : null;
    return { date, view, currentAccess, hris, history, codes, orgNames, hrTools } as const;
  }).catch((error: unknown) => {
    if (error instanceof AccessDeniedError) return { denied: true } as const;
    throw error;
  });

  if ("denied" in data) {
    return (
      <main className="page">
        <h1>볼 수 없는 사원</h1>
        <p className="alert danger">권한 범위 밖의 사원입니다. 이 시도는 기록됩니다.</p>
      </main>
    );
  }
  if (!data.view) {
    return (
      <main className="page">
        <p>
          <a href="/hr/employees">← 사원 목록</a>
        </p>
        <h1>사원 정보 없음</h1>
        <p className="muted">{data.date} 기준으로 입사 전이거나 확정되지 않은 사원입니다.</p>
      </main>
    );
  }
  const v = data.view;
  const factValue = (f: (typeof data.history)[number]) => {
    if (f.dimension === "status") {
      return f.textValue
        ? (STATUS_LABELS[f.textValue as keyof typeof STATUS_LABELS] ?? f.textValue)
        : "";
    }
    if (f.ended) return "해제";
    if (f.orgId) {
      const org = data.orgNames.get(f.orgId) ?? "알 수 없는 조직";
      return f.dimension === "concurrent" && f.codeId
        ? `${org} · ${data.codes.get(f.codeId) ?? ""}`
        : org;
    }
    return f.codeId ? (data.codes.get(f.codeId) ?? "") : "";
  };
  const active = data.history.filter((f) => f.active);
  const tools = data.hrTools;
  return (
    <main className="page wide">
      <p>
        <a href={`/hr/employees?date=${data.date}`}>← 사원 목록</a>
      </p>
      <div className="page-head">
        <div>
          <h1>
            {v.name} <span className="muted">{v.empNo}</span>
          </h1>
          <p>
            <span className={`badge ${STATUS_TONES[v.status]}`}>{STATUS_LABELS[v.status]}</span>{" "}
            <span className="muted">{data.date} 기준</span>
          </p>
        </div>
        <form method="get" className="inline-form">
          <label className="visually-hidden" htmlFor="emp-date">
            기준일
          </label>
          <input id="emp-date" type="date" name="date" defaultValue={data.date} />
          <button type="submit" className="secondary">
            기준일 보기
          </button>
        </form>
      </div>

      <section className="panel">
        <dl className="facts">
          <dt>소속</dt>
          <dd>{v.org?.name ?? "-"}</dd>
          <dt>겸직</dt>
          <dd>
            {v.concurrents.length
              ? v.concurrents
                  .map((c) => `${c.org.name}${c.duty ? `(${c.duty.name})` : ""}`)
                  .join(", ")
              : "-"}
          </dd>
          <dt>직급</dt>
          <dd>{v.grade?.name ?? "-"}</dd>
          <dt>직위</dt>
          <dd>{v.position?.name ?? "-"}</dd>
          <dt>직책</dt>
          <dd>{v.duty?.name ?? "-"}</dd>
          <dt>고용형태</dt>
          <dd>{v.employmentType?.name ?? "-"}</dd>
          <dt>직무</dt>
          <dd>{v.job?.name ?? "-"}</dd>
          <dt>입사일</dt>
          <dd>{v.hireDate}</dd>
        </dl>
      </section>

      {!data.currentAccess && (data.hris || shell.hr) && (
        <p className="alert">현재 이력과 정정 내역을 열람할 권한이 없습니다.</p>
      )}
      {data.currentAccess && data.hris && (
        <section className="panel" aria-labelledby="timeline">
          <h2 id="timeline">이력 타임라인</h2>
          <p className="muted">확정된 발령을 날짜순으로 모았습니다(HRIS).</p>
          <ol className="timeline">
            {[...new Set(active.map((f) => f.effectiveFrom))].map((day) => (
              <li key={day}>
                <strong>{day}</strong>
                <span className="muted">
                  {" "}
                  {active.find((f) => f.effectiveFrom === day)?.changeTitle ?? ""}
                </span>
                <ul>
                  {active
                    .filter((f) => f.effectiveFrom === day)
                    .map((f) => (
                      <li key={f.factId}>
                        {DIMENSIONS[f.dimension] ?? f.dimension}: {factValue(f)}
                        {f.effectiveTo ? ` (~${f.effectiveTo})` : ""}
                      </li>
                    ))}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      )}

      {tools && (
        <section className="panel" aria-labelledby="correct">
          <h2 id="correct">정정(HR 담당자)</h2>
          <p className="muted">
            입력 실수를 바로잡습니다. 실제로 바뀐 인사 내용은 정정이 아니라 새 발령으로 냅니다.
            사유는 꼭 적고, 전후 값과 함께 기록됩니다.
          </p>
          <details>
            <summary>이름·사번 정정</summary>
            <ActionForm action={correctEmployeeAction} submit="정정" variant="secondary">
              <input type="hidden" name="employeeId" value={v.id} />
              <label htmlFor="c-name">새 이름</label>
              <input id="c-name" name="name" maxLength={100} placeholder={v.name} />
              <label htmlFor="c-empno">새 사번</label>
              <input id="c-empno" name="empNo" maxLength={50} placeholder={v.empNo} />
              <label htmlFor="c-reason">사유</label>
              <input id="c-reason" name="reason" maxLength={2000} required />
            </ActionForm>
          </details>
          <div className="table-wrap">
            <table>
              <caption>확정 이력</caption>
              <thead>
                <tr>
                  <th scope="col">효력일</th>
                  <th scope="col">항목</th>
                  <th scope="col">값</th>
                  <th scope="col">건</th>
                  <th scope="col">정정</th>
                </tr>
              </thead>
              <tbody>
                {active.map((f) => (
                  <tr key={f.factId}>
                    <td className="nowrap">
                      {f.effectiveFrom}
                      {f.effectiveTo ? ` ~ ${f.effectiveTo}` : ""}
                    </td>
                    <td>{DIMENSIONS[f.dimension] ?? f.dimension}</td>
                    <td>{factValue(f)}</td>
                    <td className="muted">{f.changeTitle ?? ""}</td>
                    <td>
                      <details>
                        <summary>정정</summary>
                        <ActionForm action={correctFactAction} submit="정정" variant="secondary">
                          <input type="hidden" name="factId" value={f.factId} />
                          <input type="hidden" name="employeeId" value={v.id} />
                          {(f.dimension === "primary_org" || f.dimension === "concurrent") && (
                            <select name="orgId" defaultValue="" aria-label="새 조직">
                              <option value="">조직 그대로</option>
                              {tools.orgs
                                .filter((o) => !o.isRoot)
                                .map((o) => (
                                  <option key={o.id} value={o.id}>
                                    {o.label}
                                  </option>
                                ))}
                            </select>
                          )}
                          {CODE_DIMS[f.dimension] && !f.ended && (
                            <select name="codeId" defaultValue="" aria-label="새 값">
                              <option value="">값 그대로</option>
                              {tools.codes[CODE_DIMS[f.dimension]].map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.label}
                                </option>
                              ))}
                            </select>
                          )}
                          <input type="date" name="effectiveFrom" aria-label="새 효력일" />
                          <input
                            name="reason"
                            maxLength={2000}
                            required
                            placeholder="사유"
                            aria-label="사유"
                          />
                        </ActionForm>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {tools.corrections.length > 0 && (
            <>
              <h3>정정 이력</h3>
              <ul>
                {tools.corrections.map((c) => (
                  <li key={c.id}>
                    {formatAt(c.at, shell.timezone).slice(0, 16)} · {c.field}:{" "}
                    {JSON.stringify(c.before)} → {JSON.stringify(c.after)} · 사유: {c.reason}
                    {c.by ? ` · ${c.by}` : ""}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </main>
  );
}
