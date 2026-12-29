import type { ReactNode } from "react";
import { getDb } from "@/db/client";
import { withSession } from "@/modules/auth";
import { headcountAccess } from "@/modules/hris";
import { requireSession } from "../../session";
import { WorkspaceRouteTabs } from "../../workspace-ui";

export const dynamic = "force-dynamic";
export default async function HrisLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  // 정원은 일반 구성원에게 비공개라 볼 수 있는 사람에게만 메뉴를 보인다.
  const { canRead } = await withSession(getDb(), session, (tx) => headcountAccess(tx));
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
          ...(canRead ? [{ href: "/hris/headcount", label: "정원" }] : []),
        ]}
      />
      {children}
    </main>
  );
}
