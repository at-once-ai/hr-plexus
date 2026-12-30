import type { ReactNode } from "react";
import { logoutAction } from "../actions";
import { Nav } from "./nav";
import { loadShell } from "./shell";

export const dynamic = "force-dynamic";

// 로그인한 사용자의 공통 화면 틀(1-1): 위쪽 막대 + 왼쪽 메뉴(좁은 화면에서는 접힘).
export default async function AppLayout({ children }: { children: ReactNode }) {
  const shell = await loadShell();
  const links = [
    { href: "/", label: "홈" },
    ...shell.menuModules.flatMap((m) => [
      { href: m.href, label: m.label },
      ...(m.code === "econtract" && shell.business
        ? [{ href: "/business-contracts", label: "업무 계약" }]
        : []),
    ]),
    // 배정된 지원자가 있는 동안에만 보인다(PRD 5.2 R3).
    ...(shell.interviews.total > 0
      ? [
          {
            href: "/interviews",
            label: shell.interviews.waiting
              ? `면접 평가 (${shell.interviews.waiting})`
              : "면접 평가",
          },
        ]
      : []),
  ];
  const people = [
    { href: "/hr/org", label: "조직도" },
    ...(shell.seesPeople ? [{ href: "/hr/employees", label: "사원" }] : []),
    ...(!shell.seesPeople && shell.employeeId
      ? [{ href: `/hr/employees/${shell.employeeId}`, label: "내 정보" }]
      : []),
    ...(shell.hr
      ? [{ href: "/hr/changes", label: shell.pending ? `발령 (${shell.pending})` : "발령" }]
      : []),
    ...(shell.hrAll ? [{ href: "/hr/codes", label: "코드표" }] : []),
  ];
  const work = [
    ...(shell.admin ? [{ href: "/migration", label: "데이터 이관" }] : []),
    ...(shell.hrAll ? [{ href: "/migration/history", label: "과거 이력 이관" }] : []),
    ...(shell.admin || shell.hrAll ? [{ href: "/migration/result", label: "이관 결과 확인" }] : []),
  ];
  const settings = shell.admin
    ? [
        { href: "/settings", label: "설정 개요" },
        { href: "/settings/accounts", label: "계정·역할" },
        { href: "/settings/company", label: "회사 설정" },
        ...(shell.modules.includes("hris")
          ? [{ href: "/settings/record-cards", label: "카드 수집 항목" }]
          : []),
        { href: "/settings/audit", label: "감사 로그" },
        { href: "/settings/deliveries", label: "이벤트 전달" },
        { href: "/settings/subscription", label: "구독·크레딧" },
      ]
    : [];
  return (
    <div className="shell">
      <a className="skip" href="#content">
        본문으로 건너뛰기
      </a>
      <header className="topbar">
        <strong className="brand">{shell.tenantName}</strong>
        <div className="topbar-user">
          <span className="muted">{shell.session.email}</span>
          <a href="/change-password">비밀번호 변경</a>
          <form action={logoutAction}>
            <button type="submit" className="secondary">
              로그아웃
            </button>
          </form>
        </div>
      </header>
      <Nav
        tenantName={shell.tenantName}
        groups={[
          { label: "워크스페이스", links },
          { label: "인사 기본", links: people },
          ...(work.length ? [{ label: "데이터 이관", links: work, collapsible: true }] : []),
          ...(settings.length ? [{ label: "설정", links: settings, collapsible: true }] : []),
          { label: "지원", links: [{ href: "/support", label: "고객센터 · 공지" }] },
        ]}
      />
      <div className="content" id="content" tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}
