"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import type { SecondFactorState } from "@/modules/auth";
import { PasswordField } from "../../ui-feedback";
import { postJson, useHeadingFocus, useTask } from "../client-task";

const PAGE = "/econtract/security";
const send = <T,>(operation: string, input: object) =>
  postJson<T>(
    `/api/second-factor/${operation}`,
    input,
    "처리 결과를 확인하지 못했습니다. 화면을 새로고침해 상태를 확인하세요.",
  );
// 비밀번호는 앞뒤 빈칸도 값이므로 자르지 않는다.
const value = (event: FormEvent<HTMLFormElement>, name: string) => {
  event.preventDefault();
  return String(new FormData(event.currentTarget).get(name) ?? "");
};

export function CodeField({ id, label }: { id: string; label: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        title="숫자 6자리"
        required
      />
    </div>
  );
}

// 로그인마다 한 번 하는 인증. 마치면 같은 화면에서 하려던 일을 이어 간다.
export function SecondFactorGate({
  state,
  purpose,
}: {
  state: SecondFactorState;
  purpose: string;
}) {
  const router = useRouter();
  const { busy: running, run, notice } = useTask();
  const [done, setDone] = useState(false);
  if (state === "setup")
    return (
      <section className="panel" aria-labelledby="factor-title">
        <h3 id="factor-title">2단계 인증 등록이 필요합니다</h3>
        <p>
          {purpose} 휴대폰의 인증 앱을 한 번 등록해야 합니다. 비밀번호가 새어도 막기 위해서입니다.
        </p>
        <a className="btn" href={PAGE}>
          등록하러 가기
        </a>
      </section>
    );
  return (
    <section className="panel" aria-labelledby="factor-title">
      <h3 id="factor-title">2단계 인증</h3>
      <p>{purpose} 인증 앱의 번호를 입력하세요. 로그인할 때마다 한 번만 합니다.</p>
      <form
        className="form"
        onSubmit={(event) => {
          const code = value(event, "code");
          void run(async () => {
            await send("verify", { code });
            setDone(true);
            router.refresh();
          });
        }}
      >
        <CodeField id="factor-code" label="인증 앱의 6자리 번호" />
        <button type="submit" disabled={running || done}>
          인증하기
        </button>
      </form>
      {notice}
      <p className="hint">
        휴대폰을 바꾸거나 잃어버렸으면 <a href={PAGE}>2단계 인증</a>에서 다시 등록하세요.
      </p>
    </section>
  );
}

export function SecondFactorSettings({ state }: { state: SecondFactorState }) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [secret, setSecret] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const heading = useHeadingFocus(Boolean(secret || codes.length));
  if (codes.length)
    return (
      <section className="panel" aria-labelledby="codes-title">
        <h3 id="codes-title" ref={heading} tabIndex={-1}>
          등록했습니다. 복구코드를 보관하세요
        </h3>
        <p>
          <strong>지금 한 번만 보입니다.</strong> 휴대폰을 잃어버리면 이 코드 하나로 등록을 풀고
          다시 등록할 수 있습니다. 휴대폰이 아닌 곳에 보관하세요.
        </p>
        <ul className="recovery-codes">
          {codes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => {
            setCodes([]);
            router.refresh();
          }}
        >
          보관했습니다
        </button>
      </section>
    );
  if (state === "setup")
    return secret ? (
      <section className="panel" aria-labelledby="secret-title">
        <h3 id="secret-title" ref={heading} tabIndex={-1}>
          인증 앱에 등록하기
        </h3>
        <ol>
          <li>휴대폰에서 Google Authenticator 같은 인증 앱을 엽니다.</li>
          <li>
            &lsquo;설정 키 입력&rsquo;을 골라 아래 키를 넣습니다. 종류는 &lsquo;시간
            기준&rsquo;입니다.
          </li>
          <li>앱에 나온 6자리 번호를 입력합니다.</li>
        </ol>
        <p>
          등록 키 <code className="factor-key">{secret.match(/.{4}/g)?.join(" ")}</code>
        </p>
        <p className="hint">
          키를 다른 사람에게 보내거나 사진으로 남기지 마세요. 10분 안에 마치세요.
        </p>
        <form
          className="form"
          onSubmit={(event) => {
            const code = value(event, "code");
            void run(async () => {
              const { recoveryCodes } = await send<{ recoveryCodes: string[] }>("finish", { code });
              setSecret("");
              setCodes(recoveryCodes);
            });
          }}
        >
          <CodeField id="finish-code" label="인증 앱의 6자리 번호" />
          <div className="actions">
            <button type="submit" disabled={busy}>
              등록 완료
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setSecret("")}
            >
              처음부터 다시
            </button>
          </div>
        </form>
        {notice}
      </section>
    ) : (
      <section className="panel" aria-labelledby="setup-title">
        <h3 id="setup-title">아직 등록하지 않았습니다</h3>
        <form
          className="form"
          onSubmit={(event) => {
            const password = value(event, "password");
            void run(async () => {
              setSecret((await send<{ secret: string }>("begin", { password })).secret);
            });
          }}
        >
          <div className="field">
            <label htmlFor="setup-password">비밀번호 다시 입력</label>
            <PasswordField
              id="setup-password"
              label="비밀번호"
              name="password"
              autoComplete="current-password"
              maxLength={72}
              required
            />
          </div>
          <button type="submit" disabled={busy}>
            등록 시작
          </button>
        </form>
        {notice}
      </section>
    );
  return (
    <>
      {state === "verify" ? (
        <SecondFactorGate state={state} purpose="계약을 쓰거나 서식을 고치려면" />
      ) : (
        <p className="alert success">등록되어 있고 이번 로그인에서 인증을 마쳤습니다.</p>
      )}
      <details className="workspace-help">
        <summary>휴대폰을 바꾸거나 잃어버렸어요</summary>
        <p>
          지금 앱의 번호나 복구코드로 등록을 해제한 뒤 새 휴대폰을 등록하세요. 둘 다 없으면 회사의
          시스템 관리자에게 초기화를 요청하세요.
        </p>
        <form
          className="form"
          onSubmit={(event) => {
            const code = value(event, "code");
            void run(async () => {
              await send("release", { code });
              router.refresh();
            });
          }}
        >
          <div className="field">
            <label htmlFor="release-code">인증 앱 번호 또는 복구코드</label>
            <input id="release-code" name="code" autoComplete="off" maxLength={40} required />
          </div>
          <button type="submit" className="danger" disabled={busy}>
            등록 해제
          </button>
        </form>
        {notice}
      </details>
    </>
  );
}
