import { loadShell } from "../shell";
import { NOT_ADMIN } from "./admin";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const shell = await loadShell();
  if (!shell.admin)
    return (
      <main className="page">
        <h1>설정</h1>
        <p>{NOT_ADMIN}</p>
      </main>
    );
  const links = [
    {
      href: "/settings/company",
      title: "회사 정보",
      description: "회사 이름 · 시간대 · 조직도 공개 범위",
    },
    {
      href: "/settings/accounts",
      title: "계정·역할",
      description: "사원 연결 · 초대 · 권한과 계정 상태",
    },
    {
      href: "/settings/subscription",
      title: "구독·크레딧",
      description: "구독 상태와 기존 크레딧 사용 기록",
    },
    ...(shell.modules.includes("hris")
      ? [
          {
            href: "/settings/record-cards",
            title: "카드 수집 항목",
            description: "인사기록카드 수집과 공개 설정",
          },
        ]
      : []),
    { href: "/settings/audit", title: "감사 로그", description: "권한 범위 안의 변경·조회 기록" },
    {
      href: "/settings/deliveries",
      title: "이벤트 전달",
      description: "이벤트 전달 상태와 오류 확인",
    },
  ];
  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <h1>설정</h1>
          <p className="muted">설정의 목적을 구분하고, 필요한 관리 화면으로 이동하세요.</p>
        </div>
      </header>
      <nav className="workspace-settings-overview" aria-label="설정 분류">
        {links.map((link) => (
          <a href={link.href} key={link.href}>
            <strong>{link.title}</strong>
            <span>{link.description}</span>
          </a>
        ))}
      </nav>
    </main>
  );
}
