import { OperatorLoginForm } from "../login-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "운영사 로그인 · HR 플랫폼" };

export default function OperatorLoginPage() {
  return (
    <main className="page" style={{ maxWidth: 520, marginInline: "auto" }}>
      <OperatorLoginForm />
    </main>
  );
}
