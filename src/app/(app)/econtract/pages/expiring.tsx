import { redirect } from "next/navigation";
import { SecondFactor, todayOf } from "@/modules/auth";
import { contractExpiry } from "@/modules/econtract";
import {
  type Area,
  BASE,
  expiryUrgency,
  FIXED_TERM_NOTICE,
  isFixedTermTemplate,
  personLabel,
  templateLabel,
  UPLOAD_KIND,
} from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { mayUse } from "../area";
import { ExpiryActions } from "../expiry-actions";
import { SecondFactorGate } from "../second-factor";
import { contractView } from "../view";

function addDays(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// 곧 끝나는 계약 목록(E1~E8). HR 계약과 업무 계약이 각 구역 권한 안에서만 본다.
export async function ExpiringContractsView({
  area,
  searchParams,
}: {
  area: Area;
  searchParams: Promise<{ page?: string }>;
}) {
  const shell = await loadShell();
  if (!shell.modules.includes("econtract")) return null;
  if (!mayUse(shell, area)) redirect("/econtract/received");
  const base = BASE[area];
  const business = area === "business";
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(String(params.page ?? "1"), 10) || 1));
  const { data, error } = await contractView(shell.session, async (tx) => ({
    ...(await contractExpiry.list(tx, area, page)),
    factor: await new SecondFactor().state(tx, shell.session),
    today: await todayOf(tx),
  }));
  if (!data) return <p className="alert danger">{error}</p>;
  const tomorrow = addDays(data.today, 1);
  const maxRemindOn = addDays(data.today, 365);
  const defaultRemindOn = addDays(data.today, 14);
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>곧 끝나는 계약</h2>
          <p className="muted">
            끝나기 60일 전부터와 종료일이 지난 완료 계약을 보여 줍니다. 갱신·종료·나중에 중 처리하면
            목록에서 사라집니다. 직원이나 외부인에게는 알리지 않습니다.
          </p>
        </div>
        <a href={base}>계약 목록</a>
      </div>
      {data.factor !== "ready" && data.rows.length > 0 && (
        <SecondFactorGate state={data.factor} purpose="만료 계약을 갱신·종료·나중에 처리하려면" />
      )}
      {data.rows.length === 0 ? (
        <section className="panel">
          <p className="muted">지금 처리할 곧 끝나는 계약이 없습니다.</p>
        </section>
      ) : (
        <div className="form">
          {data.rows.map((row) => {
            const urgency = expiryUrgency(row.daysLeft);
            const fixedTerm = isFixedTermTemplate(row.template);
            const upload = row.template.startsWith(UPLOAD_KIND);
            return (
              <section key={row.id} className="panel" aria-labelledby={`exp-${row.id}`}>
                <div className="workspace-section-head">
                  <div>
                    <h3 id={`exp-${row.id}`}>
                      <a href={`${base}/${row.id}`}>
                        {personLabel(row.employeeName, row.empNo)} · {templateLabel(row.template)}
                      </a>
                    </h3>
                    <p className="muted">
                      종료일 {row.expiresOn}
                      {!business && !row.empNo && " · 외부인"}
                      {row.snoozedCount > 0 &&
                        ` · 이전 다시 알림 ${row.snoozedCount}회${row.lastRemindOn ? ` (알림일 ${row.lastRemindOn})` : ""}`}
                    </p>
                  </div>
                  <span className={`badge ${urgency.tone}`}>{urgency.label}</span>
                </div>
                {fixedTerm && <p className="alert warning">{FIXED_TERM_NOTICE}</p>}
                {data.factor === "ready" && (
                  <ExpiryActions
                    id={row.id}
                    area={area}
                    upload={upload}
                    external={business || !row.empNo}
                    partiesOk={row.partiesOk}
                    tomorrow={tomorrow}
                    maxRemindOn={maxRemindOn}
                    defaultRemindOn={defaultRemindOn}
                  />
                )}
              </section>
            );
          })}
        </div>
      )}
      <nav className="pager" aria-label="쪽 넘기기">
        {data.page > 1 && <a href={`${base}/expiring?page=${data.page - 1}`}>← 이전</a>}
        {data.more && <a href={`${base}/expiring?page=${data.page + 1}`}>다음 →</a>}
      </nav>
    </>
  );
}
