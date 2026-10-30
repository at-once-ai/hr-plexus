import { getDb } from "@/db/client";
import { myRoles, type RoleName, withSession } from "@/modules/auth";
import { logoutAction } from "./actions";
import { requireSession } from "./session";

export const dynamic = "force-dynamic";

const ROLE_NAMES: Record<RoleName, string> = {
  member: "구성원",
  leader: "리더",
  interviewer: "면접관",
  hr: "HR 담당자",
  executive: "경영진",
  sysadmin: "시스템 관리자",
};

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ changed?: string }>;
}) {
  const session = await requireSession();
  const roles = await withSession(getDb(), session, myRoles);
  const { changed } = await searchParams;
  return (
    <main className="card">
      <h1>HR 플랫폼</h1>
      {changed && (
        <p className="notice" role="status">
          비밀번호를 바꿨습니다.
        </p>
      )}
      <p>
        <strong>{session.email}</strong>
        <br />
        <span className="muted">역할: {roles.map((r) => ROLE_NAMES[r]).join(", ") || "없음"}</span>
      </p>
      {roles.includes("sysadmin") && (
        <p>
          <a href="/migration">데이터 이관</a>
        </p>
      )}
      <p className="muted">
        0단계 개발 중입니다. 상태 확인: <a href="/api/health">/api/health</a>
      </p>
      <div className="row">
        <a href="/change-password">비밀번호 변경</a>
        <form action={logoutAction}>
          <button type="submit" className="secondary">
            로그아웃
          </button>
        </form>
      </div>
    </main>
  );
}
