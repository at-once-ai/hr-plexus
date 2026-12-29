import type { ReactNode } from "react";
import { WorkspaceRouteTabs } from "../../workspace-ui";
import { loadShell } from "../shell";

export const dynamic = "force-dynamic";

export default async function AttendanceLayout({ children }: { children: ReactNode }) {
  const shell = await loadShell();
  if (!shell.modules.includes("attendance")) {
    return (
      <main className="page">
        <header className="page-head">
          <h1>근태·휴가</h1>
        </header>
        <p className="alert">
          현재 근태·휴가 모듈을 구독 중이지 않습니다. 구독 현황은 설정에서 확인하세요.
        </p>
      </main>
    );
  }
  return (
    <main className="page wide">
      <header className="page-head">
        <h1>근태·휴가</h1>
        <p className="muted">
          출퇴근 체크, 주 52시간 관리, 팀 근태 현황, 근무 유형 시점 배정, 정정 요청·승인을
          관리합니다.
        </p>
      </header>
      <WorkspaceRouteTabs
        label="근태·휴가 메뉴"
        links={[
          { href: "/attendance", label: "내 출퇴근" },
          { href: "/attendance/leave", label: "휴가 · 연차" },
          { href: "/attendance/team", label: "팀 현황" },
          { href: "/attendance/compliance", label: "법정 기준 점검" },
          { href: "/attendance/corrections", label: "정정 요청·승인" },
          { href: "/attendance/settings", label: "근무 유형 · 설정" },
        ]}
      />
      {children}
    </main>
  );
}
