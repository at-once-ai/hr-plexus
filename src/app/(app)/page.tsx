import { getDb } from "@/db/client";
import { interviewAlerts } from "@/modules/ats";
import {
  type AttendanceHomeWidget,
  formatDurationMinutes,
  formatLeaveDays,
  formatTimeInTimezone,
  getAttendanceHomeWidget,
  WEEKLY_LEVEL_BADGE,
  WEEKLY_LEVEL_LABELS,
} from "@/modules/attendance";
import { withSession } from "@/modules/auth";
import { contractConsents, contractExpiry } from "@/modules/econtract";
import { BASE, type ConsentCounts, type ExpiringCounts } from "@/modules/econtract/client";
import {
  ANNOUNCEMENT_KIND_LABEL,
  listPublishedAnnouncements,
  type PublishedAnnouncement,
} from "@/modules/support";
import { WorkspaceIcon } from "../workspace-icon";
import { ClockPanel } from "./attendance/clock-panel";
import { formatAt, loadShell, ROLE_NAMES } from "./shell";

export const dynamic = "force-dynamic";

// 홈(1-1 D3): 내 역할, 역할별 바로가기, 구독 중인 모듈. 개통 직후 시스템 관리자에게는 시작 순서 안내.
export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ changed?: string }>;
}) {
  const shell = await loadShell();
  const { changed } = await searchParams;
  // 게시 중인 운영사 점검·장애 공지는 모든 로그인 사용자에게 보인다(1-9 S3).
  let announcements: PublishedAnnouncement[] = [];
  try {
    announcements = await withSession(getDb(), shell.session, (tx) =>
      listPublishedAnnouncements(tx, 4),
    );
  } catch {
    announcements = [];
  }
  // 곧 끝나는 계약 건수와 동의 철회 요청 건수는 담당자에게만 보인다(E4·E5·C9).
  let expiring: ExpiringCounts | null = null;
  let consentCounts: ConsentCounts | null = null;
  if (shell.modules.includes("econtract") && (shell.hr || shell.business)) {
    try {
      const summary = await withSession(getDb(), shell.session, async (tx) => ({
        expiring: await contractExpiry.counts(tx),
        consentCounts: shell.hr ? await contractConsents.counts(tx) : null,
      }));
      expiring = summary.expiring;
      consentCounts = summary.consentCounts;
    } catch {
      expiring = null;
      consentCounts = null;
    }
  }
  // 근태·휴가 홈 위젯(2-1d): attendance 구독 고객사의 사원·리더·HR에게만 표시. 사원과 연결된 시스템 관리자는 본인 체크만 한다(2-1e L8).
  let attendanceWidget: AttendanceHomeWidget | null = null;
  if (shell.modules.includes("attendance")) {
    try {
      attendanceWidget = await withSession(getDb(), shell.session, (tx) =>
        getAttendanceHomeWidget(tx),
      );
    } catch {
      attendanceWidget = null;
    }
  }
  // 면접관에게는 쓸 평가를, 맡은 HR에게는 면접관에 관해 확인할 공고를 보인다(2-3h-3 M7).
  let interviews: Awaited<ReturnType<typeof interviewAlerts>> = { mine: [], postings: [] };
  if (shell.modules.includes("ats")) {
    try {
      interviews = await withSession(getDb(), shell.session, (tx) => interviewAlerts(tx));
    } catch {
      interviews = { mine: [], postings: [] };
    }
  }
  // 자주 쓰는 인사 기본과 구독 중인 모듈을 한 묶음으로 보인다.
  const about: Record<string, string> = {
    "/attendance": "출퇴근 · 주 52시간 · 연차",
    "/hris": "인사기록카드 · 증명서",
    "/ats": "공고 · 지원자 · 면접",
    "/helpdesk": "사내 규정 질문",
    "/econtract": "계약 작성 · 서명",
  };
  const people = [
    { href: "/hr/org", title: "조직도", text: "조직 구조 · 인원" },
    ...(shell.seesPeople
      ? [{ href: "/hr/employees", title: "사원 찾기", text: "소속 · 사번 · 재직 상태" }]
      : []),
    ...(shell.hr ? [{ href: "/hr/changes", title: "발령", text: "승인대기 · 확정 발령" }] : []),
    ...(shell.admin ? [{ href: "/settings", title: "설정", text: "회사 · 계정 · 기능 관리" }] : []),
  ];
  const modules = shell.menuModules.map((m) => ({
    // 카드 목록은 HR만 보므로 다른 직원은 내 카드로 바로 간다.
    href: m.href === "/hris" && !shell.hr ? "/hris/me" : m.href,
    title: m.label,
    text: about[m.href] ?? "",
  }));
  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <h1>오늘의 업무</h1>
          <p className="home-identity muted">
            <span>{shell.session.email}</span>
            <span>{shell.roles.map((r) => ROLE_NAMES[r]).join(" · ") || "역할 없음"}</span>
          </p>
        </div>
      </header>
      {changed && (
        <p className="notice" role="status">
          비밀번호를 바꿨습니다.
        </p>
      )}
      {attendanceWidget?.clock ? (
        <ClockPanel
          state={attendanceWidget.clock}
          openClockInLabel={
            attendanceWidget.clock.openClockInAt
              ? formatTimeInTimezone(
                  attendanceWidget.clock.openClockInAt,
                  attendanceWidget.clock.timezone,
                )
              : null
          }
        >
          <AttendanceSummary widget={attendanceWidget} />
        </ClockPanel>
      ) : (
        attendanceWidget && (
          <section className="panel" aria-labelledby="attendance-home-title">
            <h2 id="attendance-home-title">근태·휴가</h2>
            <AttendanceSummary widget={attendanceWidget} />
          </section>
        )
      )}
      <InterviewAlerts {...interviews} />
      {announcements.length > 0 && (
        <section className="panel" aria-labelledby="operator-announcements-home-title">
          <div className="workspace-section-head">
            <div>
              <h2 id="operator-announcements-home-title">운영사 점검·장애 공지</h2>
              <p className="muted">서비스 이용에 참고해야 할 현재 게시 중인 공지입니다.</p>
            </div>
            <a className="btn secondary" href="/support">
              공지 자세히 보기
            </a>
          </div>
          <ul className="support-banner-list">
            {announcements.slice(0, 3).map((item) => (
              <li key={item.id} className="support-banner-item">
                <span className={item.kind === "incident" ? "badge danger" : "badge warning"}>
                  {ANNOUNCEMENT_KIND_LABEL[item.kind]}
                </span>
                <div className="support-banner-text">
                  <strong>{item.title}</strong>
                  {item.kind === "maintenance" && item.maintenanceStart && item.maintenanceEnd ? (
                    <span className="muted">
                      점검 예정: {formatAt(item.maintenanceStart, shell.timezone)} ~{" "}
                      {formatAt(item.maintenanceEnd, shell.timezone)}
                    </span>
                  ) : (
                    <span className="muted">
                      게시: {formatAt(item.publishedAt, shell.timezone)}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {announcements.length > 3 && (
            <p className="muted">
              게시 중인 공지가 더 있습니다. <a href="/support">고객센터에서 전체 보기</a>
            </p>
          )}
        </section>
      )}
      {expiring && (expiring.hrCount > 0 || expiring.businessCount > 0) && (
        <section className="panel" aria-labelledby="expiring-home-title">
          <div className="workspace-section-head">
            <div>
              <h2 id="expiring-home-title">곧 끝나는 계약</h2>
              <p className="muted">
                끝나기 60일 전부터와 종료일이 지난 완료 계약 건수입니다. 담당자에게만 보입니다.
              </p>
            </div>
            {expiring.hrUrgent + expiring.businessUrgent > 0 && (
              <span className="badge danger">
                7일 이내·만료 지남 {expiring.hrUrgent + expiring.businessUrgent}건
              </span>
            )}
          </div>
          <ul className="link-list">
            {expiring.hrCount > 0 && (
              <li>
                <a href={`${BASE.hr}/expiring`}>
                  전자계약 {expiring.hrCount}건 확인하기
                  {expiring.hrUrgent > 0 && ` (긴급 ${expiring.hrUrgent}건)`}
                </a>
              </li>
            )}
            {expiring.businessCount > 0 && (
              <li>
                <a href={`${BASE.business}/expiring`}>
                  업무 계약 {expiring.businessCount}건 확인하기
                  {expiring.businessUrgent > 0 && ` (긴급 ${expiring.businessUrgent}건)`}
                </a>
              </li>
            )}
          </ul>
        </section>
      )}
      {consentCounts && consentCounts.withdrawalRequested > 0 && (
        <section className="panel" aria-labelledby="consent-withdrawal-home-title">
          <div className="workspace-section-head">
            <div>
              <h2 id="consent-withdrawal-home-title">동의 철회 요청</h2>
              <p className="muted">
                직원이 보낸 동의 관련 요청 중 HR 확인·처리가 필요한 건수입니다. HR 담당자에게만
                보입니다.
              </p>
            </div>
            <span className="badge danger">처리 필요 {consentCounts.withdrawalRequested}건</span>
          </div>
          <ul className="link-list">
            <li>
              <a href="/econtract/consents?state=withdrawal_requested">
                동의 철회 요청 {consentCounts.withdrawalRequested}건 확인하기
              </a>
            </li>
          </ul>
        </section>
      )}

      {shell.fresh && (
        <section className="notice" aria-labelledby="start-title">
          <h2 id="start-title">시작 순서</h2>
          <ol className="steps">
            <li>
              <a href="/migration">데이터 이관</a>: 엑셀 템플릿으로 조직과 사원을 한 번에 올립니다(
              <a href="/migration/guide">이관 가이드</a>).
            </li>
            <li>
              <a href="/settings/accounts">계정·역할</a>: HR 담당자 계정을 만들고 역할을 줍니다.
            </li>
          </ol>
        </section>
      )}

      <h2>인사 기본</h2>
      <QuickLinks items={people} />
      <h2>업무</h2>
      {modules.length === 0 ? (
        <p className="muted">
          구독 중인 업무 모듈이 없습니다. 기본 기능(인사 기본 정보·로그인)만 쓸 수 있습니다.
        </p>
      ) : (
        <QuickLinks items={modules} />
      )}
    </main>
  );
}

const SHOWN = 5;

// 면접 알림. 지원자 이름은 싣지 않는다.
function InterviewAlerts({ mine, postings }: Awaited<ReturnType<typeof interviewAlerts>>) {
  if (mine.length === 0 && postings.length === 0) return null;
  const todo = mine.filter((x) => !x.submitted).length;
  // 새 배정과 항목이 바뀐 것을 먼저 보인다.
  const first = [...mine].sort(
    (a, b) => Number(b.fresh || b.changed) - Number(a.fresh || a.changed),
  );
  return (
    <section className="panel" aria-labelledby="interview-home-title">
      <h2 id="interview-home-title">면접</h2>
      {mine.length > 0 ? (
        <>
          <h3>{todo > 0 ? `내가 쓸 평가 ${todo}건` : "평가 항목이 바뀐 면접"}</h3>
          <ul className="alert-list">
            {first.slice(0, SHOWN).map((x) => (
              <li key={x.id}>
                <a href={`/interviews/${x.id}`}>
                  {x.title} · {x.round}
                </a>
                {x.fresh ? <span className="badge info">새 배정</span> : null}
                {x.changed ? <span className="badge danger">평가 항목 바뀜</span> : null}
                {x.submitted ? <span className="muted">낸 평가는 그대로입니다</span> : null}
              </li>
            ))}
          </ul>
          {mine.length > SHOWN ? <a href="/interviews">{mine.length}건 모두 보기</a> : null}
        </>
      ) : null}
      {postings.length > 0 ? (
        <>
          <h3>면접관을 확인할 공고 {postings.length}개</h3>
          <ul className="alert-list">
            {postings.slice(0, SHOWN).map((x) => (
              <li key={x.id}>
                <a href={`/ats/${x.id}/interview`}>{x.title}</a>
                {x.changes > 0 ? (
                  <span className="badge danger">면접관 변경 {x.changes}건</span>
                ) : null}
                {x.items > 0 ? <span className="badge danger">평가 항목 바뀜</span> : null}
                {x.unassigned > 0 ? (
                  <span className="badge warning">면접관 없는 지원자 {x.unassigned}명</span>
                ) : null}
                {x.away > 0 ? (
                  <span className="badge warning">확인이 필요한 면접관 {x.away}명</span>
                ) : null}
              </li>
            ))}
          </ul>
          {postings.length > SHOWN ? <a href="/ats">공고 목록 보기</a> : null}
        </>
      ) : null}
    </section>
  );
}

// 이번 주 근로시간·잔여 연차와 승인 대기 건수(2-1d).
function AttendanceSummary({ widget }: { widget: AttendanceHomeWidget }) {
  return (
    <p className="inline-row clock-summary">
      {widget.weeklyLevel && widget.weeklyWorkedMinutes !== null && (
        <span>
          이번 주 <strong>{formatDurationMinutes(widget.weeklyWorkedMinutes)}</strong>{" "}
          <span className={WEEKLY_LEVEL_BADGE[widget.weeklyLevel]}>
            {WEEKLY_LEVEL_LABELS[widget.weeklyLevel]}
          </span>
        </span>
      )}
      {widget.remainingLeaveTenths !== null && (
        <span>
          잔여 연차 <strong>{formatLeaveDays(widget.remainingLeaveTenths)}</strong>
        </span>
      )}
      {widget.pendingCorrections > 0 && (
        <a href="/attendance/corrections">정정 승인 대기 {widget.pendingCorrections}건</a>
      )}
      {widget.pendingPlaceChecks > 0 && (
        <a href="/attendance/corrections#place-checks">
          장소 사유 승인 대기 {widget.pendingPlaceChecks}건
        </a>
      )}
      {widget.pendingLeaves > 0 && (
        <a href="/attendance/leave">휴가 승인 대기 {widget.pendingLeaves}건</a>
      )}
      <a href="/attendance">근태·휴가 자세히 보기</a>
    </p>
  );
}

function QuickLinks({ items }: { items: { href: string; title: string; text: string }[] }) {
  return (
    <ul className="quick-links">
      {items.map((item) => (
        <li key={item.href}>
          <a href={item.href}>
            <span className="quick-icon">
              <WorkspaceIcon href={item.href} />
            </span>
            <span>
              <strong>{item.title}</strong>
              {item.text ? <small>{item.text}</small> : null}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
