import Link from "next/link";
import { getDb } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import {
  COMPLIANCE_RULE_LABELS,
  COMPLIANCE_SEVERITY_BADGE,
  COMPLIANCE_SEVERITY_LABELS,
  type ComplianceRuleCode,
  getAttendanceComplianceReport,
} from "@/modules/attendance";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../../session";

export const dynamic = "force-dynamic";

const RULE_ORDER: ComplianceRuleCode[] = [
  "weekly_52h",
  "statutory_break",
  "missing_clock_out",
  "overtime_night_holiday",
  "annual_leave_grant",
];

export default async function AttendanceCompliancePage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string; asOf?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const rawDays = Number(params.days ?? "28");
  const days = Number.isInteger(rawDays) && rawDays >= 7 && rawDays <= 92 ? rawDays : 28;
  const asOfDate =
    isCalendarDate(params.asOf) && params.asOf >= "1970-01-01" && params.asOf <= "2100-12-31"
      ? params.asOf
      : undefined;

  const result = await withSession(getDb(), session, async (tx) => {
    try {
      return {
        ok: true as const,
        value: await getAttendanceComplianceReport(tx, { days, asOfDate }),
      };
    } catch {
      return { ok: false as const };
    }
  });

  if (!result.ok) {
    return (
      <p className="alert">
        법정 기준 점검 결과를 조회할 수 없습니다. 권한과 구독 상태를 확인하세요.
      </p>
    );
  }

  const data = result.value;
  if (data.access === "none") {
    return (
      <section className="panel">
        <h2>법정 기준 점검</h2>
        <p className="muted">{data.reason}</p>
      </section>
    );
  }

  return (
    <>
      <section className="panel" aria-labelledby="compliance-summary-heading">
        <h2 id="compliance-summary-heading">
          {data.companyWide ? "전사 5대 법정 기준 점검" : "5대 법정 기준 점검"} ({data.fromDate} ~{" "}
          {data.asOfDate}, {data.days}일)
        </h2>
        <p className="notice" role="status">
          근태·휴가 기록을 근로기준법 5대 기준과 비교한{" "}
          <strong>규칙 기반 &quot;검토 필요&quot;</strong> 결과이며 법률 판단을 하지 않습니다.
          구체적인 법적 판단이 필요하면 노무 전문가와 상담하세요.
        </p>
        <nav className="row" aria-label="점검 기간 선택">
          {[7, 28, 90].map((d) => {
            const href = asOfDate
              ? `/attendance/compliance?days=${d}&asOf=${asOfDate}`
              : `/attendance/compliance?days=${d}`;
            return (
              <Link key={d} href={href} aria-current={days === d ? "page" : undefined}>
                최근 {d}일
              </Link>
            );
          })}
        </nav>
        <p>
          <span className={COMPLIANCE_SEVERITY_BADGE.critical}>
            즉시 검토 {data.severityCounts.critical}건
          </span>{" "}
          <span className={COMPLIANCE_SEVERITY_BADGE.warning}>
            검토 필요 {data.severityCounts.warning}건
          </span>{" "}
          <span className={COMPLIANCE_SEVERITY_BADGE.info}>
            참고 확인 {data.severityCounts.info}건
          </span>
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {RULE_ORDER.map((r) => (
                  <th key={r}>{COMPLIANCE_RULE_LABELS[r]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {RULE_ORDER.map((r) => (
                  <td key={r} className="nowrap">
                    <strong>{data.ruleCounts[r]}건</strong>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        {data.truncated ? (
          <p className="alert warning">대상 인원이 많아 앞쪽 2,000명까지만 점검했습니다.</p>
        ) : null}
      </section>

      {data.access === "detail" ? (
        <section className="panel" aria-labelledby="compliance-items-heading">
          <h2 id="compliance-items-heading">
            검토 필요 목록 ({data.totalItems}건
            {data.itemsTruncated ? ` 중 상위 ${data.items.length}건 표시` : ""})
          </h2>
          {data.itemsTruncated ? (
            <p className="alert warning">
              검토 필요 항목이 많아 중요도 순으로 앞쪽 300건만 표시했습니다. 기간을 좁혀 확인하세요.
            </p>
          ) : null}
          {data.items.length === 0 ? (
            <p className="empty">선택한 기간에 검토가 필요한 항목이 없습니다.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>수준</th>
                    <th>항목</th>
                    <th>사원</th>
                    <th>소속</th>
                    <th>기준일</th>
                    <th>내용 · 안내</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr key={`${item.employeeId}-${item.rule}-${item.refDate}-${item.summary}`}>
                      <td className="nowrap">
                        <span className={COMPLIANCE_SEVERITY_BADGE[item.severity]}>
                          {COMPLIANCE_SEVERITY_LABELS[item.severity]}
                        </span>
                      </td>
                      <td className="nowrap">{COMPLIANCE_RULE_LABELS[item.rule]}</td>
                      <td className="nowrap">
                        {item.employeeName} ({item.empNo})
                      </td>
                      <td>{item.orgName}</td>
                      <td className="nowrap">{item.refDate}</td>
                      <td>
                        <strong>{item.summary}</strong>
                        <br />
                        <span className="muted">{item.detail}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      <section className="panel" aria-labelledby="compliance-org-heading">
        <h2 id="compliance-org-heading">
          {data.companyWide ? "전사 조직별 점검 요약" : "조직별 점검 요약"}
          {data.access === "summary" ? " (읽기 전용)" : ""}
        </h2>
        {data.orgSummary.length === 0 ? (
          <p className="empty">집계할 조직이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>조직</th>
                  <th>대상 인원</th>
                  <th>즉시 검토</th>
                  <th>검토 필요</th>
                  <th>참고 확인</th>
                </tr>
              </thead>
              <tbody>
                {data.orgSummary.map((o) => (
                  <tr key={o.orgId ?? "none"}>
                    <td>{o.orgName}</td>
                    <td className="nowrap">{o.headcount}명</td>
                    <td className="nowrap">
                      {o.critical > 0 ? (
                        <span className="badge danger">{o.critical}건</span>
                      ) : (
                        "0건"
                      )}
                    </td>
                    <td className="nowrap">{o.warning}건</td>
                    <td className="nowrap">{o.info}건</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
