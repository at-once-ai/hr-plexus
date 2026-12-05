import { ActivateAccountForm } from "../../email-link-forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "계정 초대 · HR 플랫폼" };

export default function ActivateAccountPage() {
  return (
    <main className="card">
      <h1>계정 초대</h1>
      <p className="muted">초대 링크로 비밀번호를 설정합니다.</p>
      <ActivateAccountForm />
    </main>
  );
}
