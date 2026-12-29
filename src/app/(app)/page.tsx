import { getDb } from "@/db/client";
import {
  type AttendanceHomeWidget,
  formatDurationMinutes,
  formatLeaveDays,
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
  // 근태·휴가 홈 위젯(2-1d): attendance 구독 고객사의 사원·리더·HR에게만 표시(시스템 관리자 미표시).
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
  const quick = [
    ...(shell.modules.includes("attendance")
      ? [{ href: "/attendance", title: "근태·휴가", text: "출퇴근 · 주 52시간 · 연차" }]
      : []),
    ...(shell.seesPeople
      ? [{ href: "/hr/employees", title: "사원 찾기", text: "소속 · 사번 · 재직 상태" }]
      : []),
    ...(shell.hr
      ? [{ href: "/hr/changes", title: "발령 확인", text: "승인대기 · 확정 발령" }]
      : []),
    ...(shell.modules.includes("hris")
      ? [
          {
            href: shell.hr ? "/hris" : "/hris/me",
            title: "인사기록",
            text: "기본 정보 · 인사기록카드",
          },
        ]
      : []),
    ...(shell.admin ? [{ href: "/settings", title: "설정", text: "회사 · 계정 · 기능 관리" }] : []),
  ];
  return (
    <main className="page wide">
      <header className="workspace-home-heading">
        <p className="eyebrow">나의 워크스페이스</p>
        <h1>
          오늘의 인사 업무를
          <br />
          한곳에서 시작하세요.
        </h1>
        <p>사람과 업무를 한눈에. 필요한 인사 업무를 시작하세요.</p>
        <p className="home-identity">
          <strong>{shell.session.email}</strong>
          <span>{shell.roles.map((r) => ROLE_NAMES[r]).join(" · ") || "역할 없음"}</span>
        </p>
      </header>
      {announcements.length > 0 && (
        <section
          className="panel support-banner"
          aria-labelledby="operator-announcements-home-title"
        >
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
      <div className="workspace-home-grid">
        <section className="workspace-home-feature">
          <p className="workspace-kicker">인사 기본</p>
          <h2>
            조직의 현재 모습을
            <br />
            살펴보세요.
          </h2>
          <p>기준일의 조직 구조와 인원을 확인하고, 권한 범위 안의 사원 정보를 이어서 확인합니다.</p>
          <a className="btn" href="/hr/org">
            조직도 보기 →
          </a>
        </section>
        <div className="workspace-quick-actions">
          {quick.map((item) => (
            <a key={item.href} href={item.href}>
              <WorkspaceIcon href={item.href} />
              <strong>{item.title}</strong>
              <span>{item.text}</span>
            </a>
          ))}
        </div>
      </div>
      {changed && (
        <p className="notice" role="status">
          비밀번호를 바꿨습니다.
        </p>
      )}
      {attendanceWidget && (
        <section className="panel" aria-labelledby="attendance-home-title">
          <div className="workspace-section-head">
            <div>
              <h2 id="attendance-home-title">근태·휴가 현황</h2>
              <p className="muted">
                오늘 출퇴근, 이번 주 누적 근로시간, 잔여 연차와 승인 대기 건수입니다.
              </p>
            </div>
            <a className="btn secondary" href="/attendance">
              근태·휴가 바로가기
            </a>
          </div>
          <p>
            {attendanceWidget.linkedEmployee ? (
              <>
                <span className="badge">
                  {attendanceWidget.todayStatus === "working"
                    ? "근무 중"
                    : attendanceWidget.todayStatus === "done"
                      ? "퇴근 완료"
                      : "출근 전"}
                </span>{" "}
                {attendanceWidget.weeklyLevel && attendanceWidget.weeklyWorkedMinutes !== null ? (
                  <>
                    이번 주{" "}
                    <strong>{formatDurationMinutes(attendanceWidget.weeklyWorkedMinutes)}</strong>{" "}
                    <span className={WEEKLY_LEVEL_BADGE[attendanceWidget.weeklyLevel]}>
                      {WEEKLY_LEVEL_LABELS[attendanceWidget.weeklyLevel]}
                    </span>{" "}
                  </>
                ) : null}
                {attendanceWidget.remainingLeaveTenths !== null ? (
                  <>
                    · 잔여 연차{" "}
                    <strong>{formatLeaveDays(attendanceWidget.remainingLeaveTenths)}</strong>
                  </>
                ) : null}
              </>
            ) : null}
            {attendanceWidget.pendingCorrections > 0 || attendanceWidget.pendingLeaves > 0 ? (
              <>
                {attendanceWidget.linkedEmployee ? " · " : ""}
                <a href="/attendance/corrections">
                  정정 대기 {attendanceWidget.pendingCorrections}건
                </a>{" "}
                / <a href="/attendance/leave">휴가 대기 {attendanceWidget.pendingLeaves}건</a>
              </>
            ) : null}
          </p>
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

      <h2>구독 중인 모듈</h2>
      {shell.menuModules.length === 0 ? (
        <p className="muted">
          구독 중인 업무 모듈이 없습니다. 기본 기능(인사 기본 정보·로그인)만 쓸 수 있습니다.
        </p>
      ) : (
        <ul className="link-list module-cards">
          {shell.menuModules.map((m) => (
            <li key={m.code}>
              <a href={m.href}>
                <strong>{m.label}</strong>
                <span>업무 시작 →</span>
              </a>
            </li>
          ))}
        </ul>
      )}

      {shell.admin && (
        <>
          <h2>관리</h2>
          <ul className="link-list">
            <li>
              <a href="/settings/accounts">계정·역할 관리</a>
            </li>
            <li>
              <a href="/settings/audit">감사 로그</a>
            </li>
            <li>
              <a href="/settings/subscription">구독·크레딧</a>
            </li>
          </ul>
        </>
      )}
    </main>
  );
}
