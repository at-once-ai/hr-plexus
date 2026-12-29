import Link from "next/link";
import { Fragment } from "react";
import { getDb } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { AccessDeniedError, withSession } from "@/modules/auth";
import {
  type HeadcountPlanRow,
  HrisJobsError,
  headcountOverview,
  listJobCodes,
} from "@/modules/hris";
import { requireSession } from "../../../session";
import { CreatePlanForm, HeadcountNotice, PlanManage } from "./forms";

export const dynamic = "force-dynamic";

type Numbers = Pick<
  HeadcountPlanRow,
  "planned" | "current" | "onLeave" | "expected" | "vacancy" | "surplus"
>;

function NumberCells({ row }: { row: Numbers }) {
  return (
    <>
      <td className="nowrap">{row.planned}명</td>
      <td className="nowrap">
        {row.current}명
        {row.onLeave > 0 ? <span className="muted"> (휴직 {row.onLeave})</span> : null}
      </td>
      <td className="nowrap">{row.expected}명</td>
      <td className="nowrap">
        {row.vacancy > 0 ? <span className="badge warning">결원 {row.vacancy}명</span> : "0명"}
      </td>
      <td className="nowrap">
        {row.surplus > 0 ? <span className="badge info">초과 {row.surplus}명</span> : "0명"}
      </td>
    </>
  );
}

export default async function HeadcountPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const asked = params.date;
  const valid = isCalendarDate(asked) && asked >= "1970-01-01" && asked <= "2100-12-31";
  // 권한 거부는 withSession 밖으로 나와야 감사 로그에 남는다.
  const result = await withSession(getDb(), session, async (tx) => {
    const view = await headcountOverview(tx, { date: valid ? asked : undefined });
    const jobs = view.writableOrgs.length > 0 ? await listJobCodes(tx) : [];
    return { ok: true as const, view, jobs };
  }).catch((error: unknown) => {
    if (error instanceof HrisJobsError || error instanceof AccessDeniedError) {
      return { ok: false as const, message: error.message };
    }
    throw error;
  });
  if (!result.ok) return <p className="alert">{result.message}</p>;

  const { view, jobs } = result;
  const canWrite = view.writableOrgs.length > 0;
  const columns = canWrite ? 9 : 8;

  return (
    <HeadcountNotice>
      <section className="panel" aria-labelledby="headcount-heading">
        <h2 id="headcount-heading">정원 현황 ({view.date} 기준)</h2>
        <form method="get" className="inline-form">
          <label>
            기준일
            <input type="date" name="date" defaultValue={view.date} required />
          </label>
          <button type="submit" className="secondary">
            조회
          </button>
          {view.date !== view.today ? <Link href="/hris/headcount">오늘로</Link> : null}
        </form>
        {asked !== undefined && !valid ? (
          <p className="alert warning">날짜가 올바르지 않아 오늘 기준으로 보여 드립니다.</p>
        ) : null}
        {view.truncated ? (
          <p className="alert warning">
            계획이 많아 1,000건까지만 계산했습니다. 합계에 빠진 계획이 있습니다.
          </p>
        ) : null}
        {view.outOfScope > 0 ? (
          <p className="alert warning">
            기준일의 조직도로는 담당 범위가 아니어서 보이지 않는 계획이 {view.outOfScope}건
            있습니다.
          </p>
        ) : null}
        {view.closedVacancy > 0 ? (
          <p className="alert warning">
            결원 중 {view.closedVacancy}명은 계획 종료일에 없는 조직의 결원이라 채용 대상이
            아닙니다.
          </p>
        ) : null}
        {view.planCount > 0 ? (
          <p>
            <strong>등록된 계획 {view.planCount}건</strong> · 계획 {view.total.planned}명 · 현원{" "}
            {view.total.current}명 · 예상 {view.total.expected}명 ·{" "}
            <span className={view.total.vacancy > 0 ? "badge warning" : "badge"}>
              결원 {view.total.vacancy}명
            </span>{" "}
            <span className={view.total.surplus > 0 ? "badge info" : "badge"}>
              초과 {view.total.surplus}명
            </span>
          </p>
        ) : null}
        <p className="muted">
          현원은 기준일의 재직·휴직 인원이고, 예상은 각 계획의 종료일에 확정된 발령·입사·퇴사를
          반영한 인원입니다. 겸직은 주 소속에서만 셉니다. 종료일이 서로 다른 계획을 더한 합계에는
          그사이 옮긴 사람이 두 번 들어갈 수 있습니다.
        </p>
        {view.orgs.length === 0 ? (
          <p className="empty">
            이 날짜에 걸친 정원 계획이 없습니다.
            {canWrite ? " 아래에서 조직별 계획을 등록해 주세요." : ""}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>조직</th>
                  <th>직무</th>
                  <th>기간</th>
                  <th>계획</th>
                  <th>현원</th>
                  <th>예상</th>
                  <th>결원</th>
                  <th>초과</th>
                  {canWrite ? <th>관리</th> : null}
                </tr>
              </thead>
              <tbody>
                {view.orgs.map((org) => {
                  const indent = { paddingInlineStart: `${1 + org.depth}rem` };
                  return (
                    <Fragment key={org.orgId}>
                      {org.subtotal ? (
                        <tr>
                          <td style={indent} className="nowrap">
                            <strong>{org.name}</strong>
                          </td>
                          <td colSpan={2} className="muted">
                            하위 조직 포함 합계
                          </td>
                          <NumberCells row={org.subtotal} />
                          {canWrite ? <td /> : null}
                        </tr>
                      ) : null}
                      {org.plans.map((plan) => (
                        <tr key={plan.id}>
                          <td style={indent} className="nowrap">
                            {org.name}
                          </td>
                          <td>
                            {plan.jobCodeId ? (plan.jobName ?? "이름 없는 직무") : "조직 전체"}
                            {plan.note ? <div className="muted">{plan.note}</div> : null}
                          </td>
                          <td>
                            <span className="nowrap">{plan.startDate} ~</span>{" "}
                            <span className="nowrap">{plan.endDate}</span>
                            {plan.closedByEnd ? (
                              <div>
                                <span className="badge warning">종료일에 없는 조직(폐지)</span>
                              </div>
                            ) : null}
                          </td>
                          <NumberCells row={plan} />
                          {canWrite ? (
                            <td>
                              {plan.canWrite ? (
                                <PlanManage
                                  key={plan.version}
                                  label={`${org.name} ${plan.jobName ?? "조직 전체"}`}
                                  plan={plan}
                                />
                              ) : null}
                            </td>
                          ) : null}
                        </tr>
                      ))}
                      {org.outsidePlans > 0 ? (
                        <tr>
                          <td colSpan={columns} className="muted" style={indent}>
                            {org.name}의 현원 중 {org.outsidePlans}명은 계획이 없는 직무이거나
                            직무가 지정되지 않아 위 계산에 없습니다.
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canWrite ? (
        <section className="panel" aria-labelledby="headcount-create-heading">
          <h2 id="headcount-create-heading">정원 등록</h2>
          <p className="muted">
            같은 조직에서 기간이 겹치면 조직 전체 계획과 직무별 계획 중 하나만 쓸 수 있습니다.
          </p>
          <CreatePlanForm orgs={view.writableOrgs} jobs={jobs} />
        </section>
      ) : null}

      {view.others.length > 0 ? (
        <section className="panel" aria-labelledby="headcount-others-heading">
          <h2 id="headcount-others-heading">다른 기간의 계획</h2>
          <ul className="summary">
            {view.others.map((o) => (
              <li key={o.id}>
                <Link href={`/hris/headcount?date=${o.startDate}`}>
                  {o.orgName} · {o.jobName ?? "조직 전체"}
                </Link>{" "}
                {o.startDate} ~ {o.endDate}, 계획 {o.planned}명
              </li>
            ))}
          </ul>
          {view.others.length === 100 ? (
            <p className="muted">시작일이 늦은 순으로 100건까지만 보여 드립니다.</p>
          ) : null}
        </section>
      ) : null}
    </HeadcountNotice>
  );
}
