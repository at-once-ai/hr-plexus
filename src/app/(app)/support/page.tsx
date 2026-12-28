import { getDb } from "@/db/client";
import { withSession } from "@/modules/auth";
import {
  ANNOUNCEMENT_KIND_LABEL,
  listPublishedAnnouncements,
  type PublishedAnnouncement,
  readSupportChannel,
} from "@/modules/support";
import { formatAt, loadShell } from "../shell";

export const dynamic = "force-dynamic";

// 1-9 고객센터 연결(S1~S4): 운영사 점검·장애 공지 열람과 안전한 외부 고객지원 연결 화면.
// 외부 위젯 스크립트나 자동 외부 요청 없이 사용자가 눌렀을 때만 검증된 https:// 주소로 이동한다.
export default async function SupportPage() {
  const shell = await loadShell();
  let announcements: PublishedAnnouncement[] = [];
  let announcementsUnavailable = false;
  try {
    announcements = await withSession(getDb(), shell.session, (tx) =>
      listPublishedAnnouncements(tx, 50),
    );
  } catch {
    announcementsUnavailable = true;
  }
  const channel = readSupportChannel();
  const hasHelpdesk = shell.modules.includes("hr_ops");

  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <p className="eyebrow">지원</p>
          <h1>고객센터 · 공지</h1>
          <p className="muted">
            운영사 점검·장애 공지를 확인하고, 서비스 오류나 이용 문의를 접수할 수 있습니다.
          </p>
        </div>
      </header>

      <section className="panel" aria-labelledby="support-announcements-heading">
        <div className="workspace-section-head">
          <div>
            <h2 id="support-announcements-heading">운영사 점검·장애 공지</h2>
            <p className="muted">
              현재 게시 중인 서비스 점검과 장애 안내만 표시됩니다. 공지가 철회되면 목록에서 바로
              사라집니다.
            </p>
          </div>
          {announcements.length > 0 && (
            <span
              className={
                announcements.some((item) => item.kind === "incident")
                  ? "badge danger"
                  : "badge warning"
              }
            >
              게시 중 {announcements.length}건
            </span>
          )}
        </div>

        {announcementsUnavailable ? (
          <p className="alert danger" role="alert">
            운영사 공지를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.
          </p>
        ) : announcements.length === 0 ? (
          <p className="empty">현재 게시 중인 점검·장애 공지가 없습니다.</p>
        ) : (
          <ul className="support-announcement-list">
            {announcements.map((item) => (
              <li
                key={item.id}
                className={`support-announcement-card support-announcement-${item.kind}`}
              >
                <div className="support-announcement-head">
                  <span className={item.kind === "incident" ? "badge danger" : "badge warning"}>
                    {ANNOUNCEMENT_KIND_LABEL[item.kind]}
                  </span>
                  <span className="muted">
                    게시 {formatAt(item.publishedAt, shell.timezone)} ({shell.timezone})
                  </span>
                </div>
                <h3 className="support-announcement-title">{item.title}</h3>
                {item.kind === "maintenance" && item.maintenanceStart && item.maintenanceEnd && (
                  <p className="support-announcement-window">
                    점검 예정: {formatAt(item.maintenanceStart, shell.timezone)} ~{" "}
                    {formatAt(item.maintenanceEnd, shell.timezone)}
                  </p>
                )}
                <p className="support-announcement-body">{item.body}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="support-contact-heading">
        <div className="workspace-section-head">
          <div>
            <h2 id="support-contact-heading">서비스 문의하기</h2>
            <p className="muted">
              접속 오류, 화면 문제, 구독·계정 지원 등 플랫폼 운영사 문의 창구입니다.
            </p>
          </div>
        </div>

        {channel.portalUrl || channel.email ? (
          <div className="support-contact-body">
            <div className="support-actions">
              {channel.portalUrl && (
                <a
                  className="btn support-action-btn"
                  href={channel.portalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  외부 고객센터에서 문의하기 ↗
                  <span className="visually-hidden"> (새 창에서 열림)</span>
                </a>
              )}
              {channel.email && (
                <a className="btn secondary support-action-btn" href={`mailto:${channel.email}`}>
                  이메일 문의 ({channel.email})
                </a>
              )}
            </div>
            <p className="muted">
              외부 고객센터로 이동할 때는 비밀번호·주민등록번호·계좌번호 같은 민감한 개인정보를
              입력하지 마세요.
            </p>
          </div>
        ) : (
          <p className="notice" role="status">
            {channel.misconfigured
              ? "외부 고객센터 연결 주소 설정을 점검하고 있습니다. 긴급한 서비스 문의는 사내 시스템 관리자에게 안내된 공식 운영사 연락처로 문의해 주세요."
              : "외부 고객지원 서비스가 아직 연결되지 않았습니다. 서비스 오류·점검·구독 문의는 사내 시스템 관리자 또는 도입 시 안내받은 공식 운영사 연락처로 문의해 주세요."}
          </p>
        )}

        <div className="support-divider">
          <h3 className="support-divider-title">사내 인사·규정 문의는 별도 창구를 이용해 주세요</h3>
          <p className="muted support-divider-copy">
            연차·복리후생·사내 규정·발령·계약서 등 회사 내부 인사 문의는 운영사 고객센터가 아닌 사내
            HR 담당자에게 문의해야 합니다.
          </p>
          {hasHelpdesk && (
            <p className="support-divider-copy">
              <a href="/helpdesk">HR 헬프데스크로 이동 →</a>
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
