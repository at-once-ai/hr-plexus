import type { ReactNode } from "react";
import { WorkspaceRouteTabs } from "../../workspace-ui";

export const dynamic = "force-dynamic";
export default function HrisLayout({ children }: { children: ReactNode }) {
  return (
    <main className="page wide">
      <header className="page-head">
        <h1>인사기록카드</h1>
      </header>
      <WorkspaceRouteTabs
        label="인사기록카드 메뉴"
        links={[
          { href: "/hris", label: "카드 목록" },
          { href: "/hris/me", label: "내 카드" },
          { href: "/hris/requests", label: "변경 요청" },
          { href: "/hris/certificates", label: "증명서" },
          { href: "/hris/jobs", label: "직무 · 역량" },
        ]}
      />
      {children}
    </main>
  );
}
