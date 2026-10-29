import { ChangePasswordForm } from "../forms";
import { requireSession } from "../session";

export const dynamic = "force-dynamic";
export const metadata = { title: "비밀번호 변경 · HR 플랫폼" };

export default async function ChangePasswordPage() {
  const session = await requireSession({ allowPasswordChange: true });
  return (
    <main className="card">
      <h1>비밀번호 변경</h1>
      {session.mustChangePassword ? (
        <p className="notice">
          임시 비밀번호로 로그인했습니다. 비밀번호를 바꿔야 다른 기능을 쓸 수 있습니다.
        </p>
      ) : (
        <p className="muted">{session.email}</p>
      )}
      <ChangePasswordForm />
      {!session.mustChangePassword && <a href="/">처음 화면으로</a>}
    </main>
  );
}
