import Link from "next/link";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";
export default function HrisLayout({ children }: { children: ReactNode }) {
  return (
    <main className="page">
      <header className="page-head">
        <h1>인사기록카드</h1>
        <nav aria-label="인사기록카드 메뉴">
          <Link href="/hris">카드 목록</Link>
          {" · "}
          <Link href="/hris/me">내 카드</Link>
          {" · "}
          <Link href="/hris/requests">변경 요청</Link>
          {" · "}
          <Link href="/hris/certificates">증명서</Link>
        </nav>
      </header>
      {children}
    </main>
  );
}
