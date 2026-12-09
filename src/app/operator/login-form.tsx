"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

type LoginResult = { stage: "enroll" | "login"; passwordChangeRequired: boolean };
type EnrollmentResult = { secret: string };
type RecoveryResult = { recoveryCodes: string[] };

async function post<T>(path: string, body: Record<string, string>) {
  const response = await fetch(path, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) throw new Error(result.error ?? "요청을 처리하지 못했습니다.");
  return result;
}

export function OperatorLoginForm() {
  const router = useRouter();
  const [flow, setFlow] = useState<
    "credentials" | "enroll" | "totp" | "recovery" | "secret" | "codes"
  >("credentials");
  const [passwordChangeRequired, setPasswordChangeRequired] = useState(false);
  const [secret, setSecret] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>, action: () => Promise<void>) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "요청을 처리하지 못했습니다.");
    } finally {
      setPending(false);
    }
  }

  async function beginEnrollment(newPassword?: string) {
    const result = await post<EnrollmentResult>("/operator/api/auth/enroll/begin", {
      ...(newPassword ? { newPassword } : {}),
    });
    setSecret(result.secret);
    setFlow("secret");
  }

  return (
    <section className="panel" aria-labelledby="operator-login-title">
      <h1 id="operator-login-title">운영사 콘솔</h1>
      {flow === "credentials" && (
        <form
          method="post"
          className="form"
          onSubmit={(event) =>
            submit(event, async () => {
              const data = new FormData(event.currentTarget);
              const result = await post<LoginResult>("/operator/api/auth/login", {
                email: String(data.get("email") ?? ""),
                password: String(data.get("password") ?? ""),
              });
              setPasswordChangeRequired(result.passwordChangeRequired);
              setFlow(result.stage === "enroll" ? "enroll" : "totp");
            })
          }
        >
          <label htmlFor="operator-email">이메일</label>
          <input
            id="operator-email"
            name="email"
            type="email"
            maxLength={254}
            autoComplete="username"
            required
          />
          <label htmlFor="operator-password">비밀번호</label>
          <input
            id="operator-password"
            name="password"
            type="password"
            maxLength={72}
            autoComplete="current-password"
            required
          />
          <button className="btn" type="submit" disabled={pending}>
            {pending ? "확인 중…" : "계속"}
          </button>
        </form>
      )}

      {flow === "enroll" && (
        <form
          method="post"
          className="form"
          onSubmit={(event) =>
            submit(event, async () => {
              const data = new FormData(event.currentTarget);
              const password = String(data.get("newPassword") ?? "");
              const confirmation = String(data.get("confirmation") ?? "");
              if (passwordChangeRequired && (!password || password !== confirmation))
                throw new Error("새 비밀번호를 두 칸에 똑같이 입력하세요.");
              await beginEnrollment(passwordChangeRequired ? password : undefined);
            })
          }
        >
          <p>인증 앱 등록을 완료해야 콘솔에 들어갈 수 있습니다.</p>
          {passwordChangeRequired && (
            <>
              <label htmlFor="operator-new-password">새 비밀번호</label>
              <input
                id="operator-new-password"
                name="newPassword"
                type="password"
                minLength={12}
                maxLength={72}
                autoComplete="new-password"
                required
              />
              <label htmlFor="operator-password-confirmation">새 비밀번호 확인</label>
              <input
                id="operator-password-confirmation"
                name="confirmation"
                type="password"
                minLength={12}
                maxLength={72}
                autoComplete="new-password"
                required
              />
            </>
          )}
          <button className="btn" type="submit" disabled={pending}>
            {pending
              ? "준비 중…"
              : passwordChangeRequired
                ? "비밀번호 변경 후 등록"
                : "인증 앱 등록 시작"}
          </button>
        </form>
      )}

      {flow === "secret" && (
        <form
          method="post"
          className="form"
          onSubmit={(event) =>
            submit(event, async () => {
              const data = new FormData(event.currentTarget);
              const result = await post<RecoveryResult>("/operator/api/auth/enroll/finish", {
                code: String(data.get("code") ?? ""),
              });
              setSecret("");
              setRecoveryCodes(result.recoveryCodes);
              setFlow("codes");
            })
          }
        >
          <p>
            인증 앱에서 계정을 직접 추가하고 아래 키를 입력하세요. 키를 URL이나 다른 사람에게 보내지
            마세요.
          </p>
          <fieldset className="panel">
            <legend>인증 앱 등록 키</legend>
            <code>{secret}</code>
          </fieldset>
          <label htmlFor="operator-enrollment-code">인증 앱의 6자리 코드</label>
          <input
            id="operator-enrollment-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
          />
          <button className="btn" type="submit" disabled={pending}>
            {pending ? "확인 중…" : "등록 완료"}
          </button>
        </form>
      )}

      {flow === "totp" && (
        <form
          method="post"
          className="form"
          onSubmit={(event) =>
            submit(event, async () => {
              const data = new FormData(event.currentTarget);
              await post("/operator/api/auth/login/complete", {
                code: String(data.get("code") ?? ""),
              });
              router.replace("/operator");
              router.refresh();
            })
          }
        >
          <label htmlFor="operator-totp-code">인증 앱 코드</label>
          <input
            id="operator-totp-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
          />
          <button className="btn" type="submit" disabled={pending}>
            {pending ? "확인 중…" : "로그인"}
          </button>
          <button className="btn secondary" type="button" onClick={() => setFlow("recovery")}>
            복구 코드 사용
          </button>
        </form>
      )}

      {flow === "recovery" && (
        <form
          method="post"
          className="form"
          onSubmit={(event) =>
            submit(event, async () => {
              const data = new FormData(event.currentTarget);
              await post("/operator/api/auth/login/recover", {
                code: String(data.get("code") ?? ""),
              });
              setPasswordChangeRequired(false);
              setFlow("enroll");
              await beginEnrollment();
            })
          }
        >
          <label htmlFor="operator-recovery-code">일회용 복구 코드</label>
          <input
            id="operator-recovery-code"
            name="code"
            autoComplete="off"
            maxLength={43}
            required
          />
          <button className="btn" type="submit" disabled={pending}>
            {pending ? "확인 중…" : "복구하고 인증 앱 다시 등록"}
          </button>
          <button className="btn secondary" type="button" onClick={() => setFlow("totp")}>
            인증 앱 코드로 돌아가기
          </button>
        </form>
      )}

      {flow === "codes" && (
        <div>
          <h2>복구 코드 — 이번 한 번만 표시됩니다</h2>
          <p>안전한 곳에 보관하세요. 각 코드는 한 번만 쓸 수 있습니다.</p>
          <ol>
            {recoveryCodes.map((code) => (
              <li key={code}>
                <code>{code}</code>
              </li>
            ))}
          </ol>
          <button className="btn" type="button" onClick={() => router.replace("/operator")}>
            보관했고 콘솔로 이동
          </button>
        </div>
      )}

      <p className="alert" role="status" aria-live="polite">
        {error}
      </p>
    </section>
  );
}
