import type { ReactNode } from "react";
import { ACCESS_LEVELS, BASE, NOTICE } from "@/modules/econtract/client";
import { NOT_SUBSCRIBED } from "@/modules/subscription";
import { WorkspaceRouteTabs } from "../../workspace-ui";
import { mayUse } from "../econtract/area";
import { loadShell } from "../shell";

export const dynamic = "force-dynamic";

export default async function BusinessLayout({ children }: { children: ReactNode }) {
  const shell = await loadShell();
  const base = BASE.business;
  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <h1>업무 계약</h1>
          <p className="muted">
            거래처 등 외부 상대방과의 계약입니다. HR 계약과 나뉘어 있어 서로 볼 수 없습니다.
            {shell.business && ` 내 권한: ${ACCESS_LEVELS[shell.business]}`}
          </p>
        </div>
        <span className="badge warning">시험용</span>
      </header>
      <p className="alert warning">{NOTICE} 실제 거래처의 정보와 금액을 입력하지 마세요.</p>
      {!shell.modules.includes("econtract") ? (
        <p className="notice">{NOT_SUBSCRIBED}</p>
      ) : !mayUse(shell, "business") ? (
        <p className="notice">
          업무 계약 권한이 없습니다. 필요하면 시스템 관리자에게 요청하세요. 내가 서명할 계약은{" "}
          <a href="/econtract/received">받은 계약</a>에 있습니다.
        </p>
      ) : (
        <>
          <WorkspaceRouteTabs
            label="업무 계약 메뉴"
            links={[
              { href: base, label: "계약" },
              { href: `${base}/expiring`, label: "곧 끝나는 계약" },
              { href: `${base}/templates`, label: "서식" },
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
