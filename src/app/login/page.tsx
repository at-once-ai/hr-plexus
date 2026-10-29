import { redirect } from "next/navigation";
import { LoginForm } from "../forms";
import { currentSession } from "../session";

export const dynamic = "force-dynamic";
export const metadata = { title: "로그인 · HR 플랫폼" };

export default async function LoginPage() {
  if (await currentSession()) redirect("/");
  return (
    <main className="card">
      <h1>로그인</h1>
      <p className="muted">회사에서 받은 이메일과 비밀번호를 입력하세요.</p>
      <LoginForm />
    </main>
  );
}
