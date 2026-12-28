import type { ReactNode } from "react";
import { BASE, NOTICE } from "@/modules/econtract/client";
import { NOT_SUBSCRIBED } from "@/modules/subscription";
import { WorkspaceRouteTabs } from "../../workspace-ui";
import { loadShell } from "../shell";

export const dynamic = "force-dynamic";

// 받은 계약과 2단계 인증은 두 구역이 함께 쓴다(Z8).
export default async function EcontractLayout({ children }: { children: ReactNode }) {
  const shell = await loadShell();
  const blocked = !shell.modules.includes("econtract") ? NOT_SUBSCRIBED : null;
  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <h1>전자계약</h1>
          <p className="muted">
            {shell.hr
              ? "계약서를 쓰고 서명을 요청합니다. 회사 서명자, 상대방(직원이나 외부인) 순서로 서명합니다."
              : "받은 계약서를 확인하고 서명합니다."}
          </p>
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
              ...(shell.hr
                ? [
                    { href: "/econtract", label: "계약" },
                    { href: "/econtract/expiring", label: "곧 끝나는 계약" },
                    { href: "/econtract/consents", label: "동의 현황" },
                    { href: "/econtract/templates", label: "서식" },
                  ]
                : []),
              ...(!shell.hr && shell.business ? [{ href: BASE.business, label: "업무 계약" }] : []),
              { href: "/econtract/received", label: "받은 계약" },
              { href: "/econtract/security", label: "2단계 인증" },
            ]}
          />
          {children}
        </>
      )}
    </main>
  );
}
