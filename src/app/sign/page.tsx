import type { Metadata } from "next";
import { NOTICE } from "@/modules/econtract/client";
import { EntryForm } from "./entry";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "계약서 확인",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function SignEntryPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string }>;
}) {
  const { done } = await searchParams;
  return (
    <main className="page sign-page">
      <h1>계약서 확인</h1>
      <p className="alert warning">{NOTICE} 실제 개인정보를 입력하지 마세요.</p>
      {done === "declined" && (
        <p className="alert success" role="status">
          서명을 거절했습니다. 적은 사유는 계약을 보낸 회사의 담당자가 확인합니다. 이 창을 닫아도
          됩니다.
        </p>
      )}
      {done === "left" && (
        <p className="alert success" role="status">
          계약서를 닫았습니다. 다시 보려면 메일이나 카카오톡(문자)의 링크를 여세요.
        </p>
      )}
      <EntryForm finished={done === "declined" || done === "left"} />
    </main>
  );
}
