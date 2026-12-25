import type { ReactNode } from "react";
import { NOTICE } from "@/modules/econtract/client";
import { NOT_SUBSCRIBED } from "@/modules/subscription";
import { WorkspaceRouteTabs } from "../../workspace-ui";
import { loadShell } from "../shell";

export const dynamic = "force-dynamic";

export default async function EcontractLayout({ children }: { children: ReactNode }) {
  const shell = await loadShell();
  const blocked = !shell.modules.includes("econtract")
    ? NOT_SUBSCRIBED
    : !shell.hr
      ? "지금은 HR 담당자가 계약서를 쓰고 요청하는 기능만 있습니다. 받은 계약서를 보고 서명하는 화면은 다음 단계에서 열립니다."
      : null;
  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <h1>전자계약</h1>
          <p className="muted">근로계약서를 쓰고, 빠진 항목을 확인한 뒤 서명을 요청합니다.</p>
        </div>
        <span className="badge warning">시험용</span>
      </header>
      <p className="alert warning">{NOTICE} 실제 직원의 개인정보와 임금을 입력하지 마세요.</p>
      {blocked ? (
        <p className="notice">{blocked}</p>
      ) : (
        <>
          <WorkspaceRouteTabs
            label="전자계약 메뉴"
            links={[
              { href: "/econtract", label: "계약" },
              { href: "/econtract/templates", label: "서식" },
            ]}
          />
          {children}
        </>
      )}
    </main>
  );
}
