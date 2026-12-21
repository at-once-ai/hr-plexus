import { helpdeskModelConfig } from "@/config/env";
import { NOT_SUBSCRIBED } from "@/modules/subscription";
import { loadShell } from "../shell";
import { HelpdeskWorkspace } from "./workspace";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "HR 헬프데스크 · HR 플랫폼",
  robots: { index: false, follow: false },
};
export default async function HelpdeskPage() {
  const shell = await loadShell();
  if (!shell.modules.includes("hr_ops"))
    return (
      <main className="page">
        <h1>HR 헬프데스크</h1>
        <p className="alert">{NOT_SUBSCRIBED}</p>
      </main>
    );
  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <h1>HR 헬프데스크</h1>
          <p className="eyebrow">HR 운영</p>
          <p className="muted">질문과 관련된 게시 조항을 찾고, 원문과 출처를 직접 확인하세요.</p>
        </div>
        <span className="badge warning">시험용 mock</span>
      </header>
      <p className="alert">
        실제 AI가 아닌 합성 시험용 응답입니다. 실제 고객 규정·개인정보를 입력하지 마세요. 외부 API를
        호출하지 않습니다.
      </p>
      <HelpdeskWorkspace
        manage={shell.hrAll}
        admin={shell.admin}
        enabled={helpdeskModelConfig().mode === "mock"}
      />
    </main>
  );
}
