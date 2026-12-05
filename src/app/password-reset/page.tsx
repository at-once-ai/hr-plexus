import { PasswordResetForm } from "../email-link-forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "비밀번호 재설정 · HR 플랫폼" };

export default function PasswordResetPage() {
  return (
    <main className="card">
      <h1>비밀번호 재설정</h1>
      <p className="muted">계정 이메일을 입력하면 재설정 안내를 보냅니다.</p>
      <PasswordResetForm />
    </main>
  );
}
