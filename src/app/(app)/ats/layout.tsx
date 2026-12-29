import type { ReactNode } from "react";
import { WorkspaceRouteTabs } from "../../workspace-ui";

export const dynamic = "force-dynamic";

export default function AtsLayout({ children }: { children: ReactNode }) {
  return (
    <main className="page wide">
      <header className="page-head">
        <h1>채용</h1>
      </header>
      <WorkspaceRouteTabs
        label="채용 메뉴"
        links={[
          { href: "/ats", label: "공고" },
          { href: "/ats/settings", label: "보관 기간" },
        ]}
      />
      {children}
    </main>
  );
}
