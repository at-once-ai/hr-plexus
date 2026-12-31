"use client";

import { usePathname } from "next/navigation";
import { WorkspaceRouteTabs } from "../../workspace-ui";

// 공고 하나를 열면 그 공고의 제목과 탭만 보이도록 채용 전체 머리를 뺀다.
export function AtsTop() {
  if (!["/ats", "/ats/settings"].includes(usePathname())) return null;
  return (
    <>
      <header className="page-head">
        <h1>채용</h1>
      </header>
      <WorkspaceRouteTabs
        label="채용 메뉴"
        links={[
          { href: "/ats", label: "공고" },
          { href: "/ats/settings", label: "채용 설정" },
        ]}
      />
    </>
  );
}
