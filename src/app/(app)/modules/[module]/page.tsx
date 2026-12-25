import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { withSession } from "@/modules/auth";
import { isModuleCode, isSubscribed, moduleLabel, NOT_SUBSCRIBED } from "@/modules/subscription";
import { requireSession } from "../../../session";
import { moduleHref } from "../../shell";

export const dynamic = "force-dynamic";

// 업무 모듈 자리(1-1 D2). 구독 중이면 "준비 중", 아니면 막는다(PRD 14.4-14 기능 막기).
export default async function ModulePage({ params }: { params: Promise<{ module: string }> }) {
  const session = await requireSession();
  const { module } = await params;
  const subscribed =
    isModuleCode(module) && (await withSession(getDb(), session, (tx) => isSubscribed(tx, module)));
  // 예전에 저장한 안내 화면 주소는 실제 화면으로 보낸다.
  if (subscribed && moduleHref(module) !== `/modules/${module}`) redirect(moduleHref(module));
  return (
    <main className="page">
      {subscribed ? (
        <>
          <h1>{moduleLabel(module)}</h1>
          <p className="notice" role="status">
            준비 중인 화면입니다. 1단계에서 차례로 열립니다.
          </p>
        </>
      ) : (
        <>
          <h1>사용할 수 없는 모듈</h1>
          <p>{NOT_SUBSCRIBED}</p>
        </>
      )}
    </main>
  );
}
