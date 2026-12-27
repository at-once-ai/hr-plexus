import { isCalendarDate } from "@/lib/input";
import {
  AUDIT_GROUPS,
  type AuditGroupKey,
  auditLabel,
  auditTargetLabel,
  listUsers,
  searchAuditLogs,
  todayOf,
} from "@/modules/auth";
import { addDays } from "@/modules/core-hr";
import { formatAt, loadShell } from "../../shell";
import { adminView, NOT_ADMIN } from "../admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "감사 로그 · HR 플랫폼" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 내용 칸: 상세 값을 짧은 글로(HTML로 넣지 않고 글자로만 보여 준다)
function describe(detail: unknown) {
  if (!detail || typeof detail !== "object") return "";
  const text = JSON.stringify(detail);
  return text === "{}" ? "" : text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

type Search = { from?: string; to?: string; group?: string; actor?: string; page?: string };

// 감사 로그 조회(1-1 D10): 기간·종류·처리자, 100건씩. 내려받기는 만들지 않는다.
export default async function AuditPage({ searchParams }: { searchParams: Promise<Search> }) {
  const q = await searchParams;
  if ([q.from, q.to].some((value) => value && !isCalendarDate(value))) {
    return (
      <main className="page">
        <h1>조회 날짜 확인</h1>
        <p className="alert">달력에 있는 날짜를 입력하세요.</p>
      </main>
    );
  }
  const { timezone } = await loadShell();
  const data = await adminView(async (tx) => {
    const today = await todayOf(tx);
    const from = q.from && isCalendarDate(q.from) ? q.from : addDays(today, -6);
    const to = q.to && isCalendarDate(q.to) ? q.to : today;
    const group = AUDIT_GROUPS.find((g) => g.key === q.group)?.key as AuditGroupKey | undefined;
    const actor = q.actor && UUID.test(q.actor) ? q.actor : undefined;
    const page = Math.max(1, Math.min(10_000, Number.parseInt(q.page ?? "1", 10) || 1));
    const result = await searchAuditLogs(tx, { from, to, group, actorUserId: actor, page });
    const users = await listUsers(tx);
    return { from, to, group, actor, ...result, users };
  });
  if (!data) {
    return (
      <main className="page">
        <h1>감사 로그</h1>
        <p>{NOT_ADMIN}</p>
      </main>
    );
  }
  const link = (page: number) => {
    const params = new URLSearchParams({ from: data.from, to: data.to, page: String(page) });
    if (data.group) params.set("group", data.group);
    if (data.actor) params.set("actor", data.actor);
    return `/settings/audit?${params}`;
  };
  return (
    <main className="page wide">
      <h1>감사 로그</h1>
      <p className="muted">
        누가 언제 무엇을 보고 바꿨는지의 기록입니다. 고치거나 지울 수 없고, 이 화면을 본 것도
        기록됩니다.
      </p>
      <form className="filters" method="get">
        <label>
          시작일
          <input type="date" name="from" defaultValue={data.from} />
        </label>
        <label>
          종료일
          <input type="date" name="to" defaultValue={data.to} />
        </label>
        <label>
          종류
          <select name="group" defaultValue={data.group ?? ""}>
            <option value="">전체</option>
            {AUDIT_GROUPS.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          처리자
          <select name="actor" defaultValue={data.actor ?? ""}>
            <option value="">전체</option>
            {data.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.email}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">조회</button>
      </form>

      <div className="table-wrap">
        <table>
          <caption>
            {data.from} ~ {data.to} · {data.page}쪽 ({data.rows.length}건)
          </caption>
          <thead>
            <tr>
              <th scope="col">일시</th>
              <th scope="col">처리자</th>
              <th scope="col">종류</th>
              <th scope="col">대상</th>
              <th scope="col">내용</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={5} className="empty">
                  기록이 없습니다.
                </td>
              </tr>
            )}
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{formatAt(r.at, timezone)}</td>
                <td>
                  {r.actorEmail ?? (
                    <span className="muted">
                      {/* 계정 없이 계약을 처리하는 것은 메일 링크로 들어온 상대방뿐이다. */}
                      {r.action.startsWith("econtract.") ? "계약 상대방(외부인)" : "시스템·운영사"}
                    </span>
                  )}
                </td>
                <td className="nowrap">{auditLabel(r.action)}</td>
                <td className="muted">
                  {auditTargetLabel(r.targetType)}
                  {r.asOf ? ` (기준일 ${r.asOf})` : ""}
                </td>
                <td className="detail">{describe(r.detail)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">일시는 회사 시간대({timezone}) 기준입니다.</p>
      <nav className="pager" aria-label="쪽 넘기기">
        {data.page > 1 && <a href={link(data.page - 1)}>← 이전 100건</a>}
        {data.hasMore && <a href={link(data.page + 1)}>다음 100건 →</a>}
      </nav>
    </main>
  );
}
