import type { ReactNode } from "react";
import { WorkspaceRouteTabs } from "../../workspace-ui";
import { loadShell } from "../shell";

export const dynamic = "force-dynamic";

// 데이터 이관 화면의 공통 머리. 자기가 쓸 수 있는 화면만 탭으로 보인다.
export default async function MigrationLayout({ children }: { children: ReactNode }) {
  const { admin, hrAll } = await loadShell();
  return (
    <main className="page wide">
      <header className="page-head">
        <h1>데이터 이관</h1>
      </header>
      {admin || hrAll ? (
        <WorkspaceRouteTabs
          label="데이터 이관 메뉴"
          links={[
            ...(admin ? [{ href: "/migration", label: "표준 이관" }] : []),
            ...(hrAll ? [{ href: "/migration/history", label: "과거 이력" }] : []),
            { href: "/migration/result", label: "결과 확인" },
            { href: "/migration/guide", label: "가이드" },
          ]}
        />
      ) : null}
      {children}
    </main>
  );
}
