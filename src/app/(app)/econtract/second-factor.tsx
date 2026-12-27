"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { totpUri } from "@/lib/totp-uri";
import type { SecondFactorState } from "@/modules/auth";
import { PasswordField } from "../../ui-feedback";
import { postJson, useHeadingFocus, useTask } from "../client-task";
import { QrCode } from "./qr-code";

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

// 직접 누를 때만 복사한다. 브라우저가 막으면 손으로 옮기도록 알린다.
function CopyButton({ text, label }: { text: string; label: string }) {
  const [news, setNews] = useState("");
  return (
    <p>
      <button
        type="button"
        className="secondary small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setNews("복사했습니다.");
          } catch {
            setNews("복사하지 못했습니다. 직접 옮겨 적으세요.");
          }
        }}
      >
        {label}
      </button>{" "}
      <span role="status">{news}</span>
    </p>
  );
}

// 인증 앱을 처음 쓰는 사람을 위한 안내. 앱 화면의 이름은 버전에 따라 조금 다를 수 있다.
function FirstTimeGuide() {
  return (
    <details className="workspace-help" open>
      <summary>인증 앱을 처음 쓰시나요?</summary>
      <p>
        인증 앱은 30초마다 바뀌는 6자리 번호를 보여 주는 무료 휴대폰 앱입니다. 비밀번호가 새어도 내
        휴대폰이 없으면 계약을 쓰거나 요청하거나 회사를 대표해 서명할 수 없습니다. 로그인 자체를
        막지는 않으니 비밀번호가 새면 바로 바꾸세요. 문자나 전화를 받지 않고, 인터넷이 끊겨도 번호가
        나옵니다.
      </p>
      <ol>
        <li>
          휴대폰의 <strong>Play 스토어</strong>(안드로이드)나 <strong>App Store</strong>(아이폰)에서{" "}
          <strong>Google Authenticator</strong>를 찾아 설치합니다. 만든 곳이 Google LLC인지
          확인하세요.
        </li>
        <li>앱을 엽니다. 로그인하라고 나오면 계정 없이 써도 됩니다.</li>
        <li>이 화면에서 비밀번호를 넣고 등록을 시작하면 다음 순서를 알려 드립니다.</li>
      </ol>
      <p className="hint">
        이미 쓰는 인증 앱(Microsoft Authenticator 등)이 있으면 그 앱에 추가해도 됩니다. 등록은 한
        번만 합니다.
      </p>
    </details>
  );
}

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

const remembered = (event: FormEvent<HTMLFormElement>) =>
  new FormData(event.currentTarget).get("remember") === "on";
function RememberField() {
  return (
    <>
      <label className="consent">
        <input type="checkbox" name="remember" />이 브라우저에서 14일 동안 다시 묻지 않기
      </label>
      <p className="hint">
        혼자 쓰는 PC에서만 체크하세요. 회사를 대표해 서명할 때는 기억한 브라우저에서도 번호를
        묻습니다.
      </p>
    </>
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
      <p>{purpose} 인증 앱의 번호를 입력하세요. 한 번 하면 이번 로그인 동안 다시 묻지 않습니다.</p>
      <form
        method="post"
        className="form"
        onSubmit={(event) => {
          const code = value(event, "code");
          const remember = remembered(event);
          void run(async () => {
            await send("verify", { code, remember });
            setDone(true);
            router.refresh();
          });
        }}
      >
        <CodeField id="factor-code" label="인증 앱의 6자리 번호" />
        <p className="hint">등록할 때 쓴 휴대폰의 인증 앱을 열면 번호가 보입니다.</p>
        <RememberField />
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

export function SecondFactorSettings({
  state,
  account,
}: {
  state: SecondFactorState;
  // 인증 앱에 표시되는 이름
  account: string;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [secret, setSecret] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const secretHeading = useHeadingFocus(Boolean(secret));
  const codesHeading = useHeadingFocus(codes.length > 0);
  const forgetting = useTask();
  const [forgot, setForgot] = useState(false);
  if (codes.length)
    return (
      <section className="panel" aria-labelledby="codes-title">
        <h3 id="codes-title" ref={codesHeading} tabIndex={-1}>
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
        <CopyButton text={codes.join("\n")} label="복구코드 모두 복사" />
        <p className="hint">
          종이에 적어 두거나 비밀번호 관리 앱에 넣으세요. 메일이나 메신저로 보내지 마세요.
          복구코드가 없으면 휴대폰을 잃어버렸을 때 회사의 시스템 관리자가 초기화해 줘야 합니다.
        </p>
        <form
          method="post"
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            setCodes([]);
            router.refresh();
          }}
        >
          <label className="consent">
            <input type="checkbox" required />
            복구코드를 보관했습니다. 다시 볼 수 없다는 것을 알고 있습니다.
          </label>
          <button type="submit">마치기</button>
        </form>
      </section>
    );
  if (state === "setup")
    return secret ? (
      <section className="panel" aria-labelledby="secret-title">
        <h3 id="secret-title" ref={secretHeading} tabIndex={-1}>
          인증 앱에 등록하기
        </h3>
        <ol>
          <li>
            휴대폰에서 인증 앱을 열고 <strong>+</strong> 단추를 누른 뒤{" "}
            <strong>QR 코드 스캔</strong>을 고릅니다. 카메라 사용을 물으면 허용하세요.
          </li>
          <li>
            아래 QR 코드를 비춥니다. 휴대폰의 기본 카메라가 아니라 <strong>인증 앱</strong>으로
            찍으세요.
            <QrCode text={totpUri(secret, account)} label="인증 앱 등록용 QR 코드" />
          </li>
          <li>앱에 나온 6자리 번호를 아래에 입력합니다. 번호는 30초마다 바뀝니다.</li>
        </ol>
        <details className="workspace-help">
          <summary>QR 코드를 찍을 수 없어요</summary>
          <p>이 화면을 휴대폰에서 보고 있거나 카메라를 쓸 수 없으면 키를 직접 넣으세요.</p>
          <ol>
            <li>
              앱에서 <strong>+</strong> 단추를 누르고 <strong>설정 키 입력</strong>을 고릅니다.
            </li>
            <li>
              <strong>계정 이름</strong>에는 알아보기 쉬운 이름을 적습니다. 예: HR PLEXUS
            </li>
            <li>
              <strong>내 키</strong>에 아래 등록 키를 넣습니다. 띄어쓰기와 대소문자는 달라도 됩니다.
              <p>
                <code className="factor-key">{secret.match(/.{4}/g)?.join(" ")}</code>
              </p>
              <CopyButton text={secret} label="등록 키 복사" />
            </li>
            <li>
              키 종류는 <strong>시간 기준</strong> 그대로 두고 <strong>추가</strong>를 누릅니다.
            </li>
          </ol>
        </details>
        <p className="hint">
          QR 코드와 키를 다른 사람에게 보내거나 사진으로 남기지 마세요. 10분 안에 마치세요.
        </p>
        <form
          method="post"
          className="form"
          onSubmit={(event) => {
            const code = value(event, "code");
            const remember = remembered(event);
            void run(async () => {
              const { recoveryCodes } = await send<{ recoveryCodes: string[] }>("finish", {
                code,
                remember,
              });
              setSecret("");
              setCodes(recoveryCodes);
            });
          }}
        >
          <CodeField id="finish-code" label="인증 앱의 6자리 번호" />
          <RememberField />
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
        <details className="workspace-help">
          <summary>번호가 맞지 않는다고 나와요</summary>
          <ul>
            <li>번호가 바뀐 직후에 새 번호를 입력해 보세요.</li>
            <li>휴대폰 설정에서 날짜와 시간을 &lsquo;자동&rsquo;으로 맞추세요.</li>
            <li>
              키를 직접 넣었다면 잘못 적었을 수 있습니다. 앱에서 그 항목을 지우고 다시 넣으세요.
            </li>
            <li>
              처음부터 다시 시작했다면 키가 바뀝니다. 앱의 이전 항목을 지우고 새로 등록하세요.
            </li>
          </ul>
          <p>5번 틀리면 15분 동안 입력할 수 없습니다.</p>
        </details>
      </section>
    ) : (
      <>
        <FirstTimeGuide />
        <section className="panel" aria-labelledby="setup-title">
          <h3 id="setup-title">아직 등록하지 않았습니다</h3>
          <form
            method="post"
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
      </>
    );
  return (
    <>
      {state === "verify" ? (
        <SecondFactorGate state={state} purpose="계약을 쓰거나 서식을 고치려면" />
      ) : (
        <p className="alert success">등록되어 있고 이번 로그인에서 인증을 마쳤습니다.</p>
      )}
      <details className="workspace-help">
        <summary>기억한 브라우저 지우기</summary>
        <p>
          다른 PC에서 기억하게 했거나 PC를 잃어버렸을 때 누르세요. 모든 브라우저에서 다음 로그인부터
          번호를 다시 묻습니다. 비밀번호를 바꿔도 함께 지워집니다.
        </p>
        <button
          type="button"
          className="secondary"
          disabled={forgetting.busy}
          onClick={() =>
            void forgetting.run(async () => {
              setForgot(false);
              await send("forget", {});
              setForgot(true);
            })
          }
        >
          모두 지우기
        </button>
        <p role="status">{forgot ? "모두 지웠습니다." : ""}</p>
        {forgetting.notice}
      </details>
      <details className="workspace-help">
        <summary>휴대폰을 바꾸거나 잃어버렸어요</summary>
        <p>
          지금 앱의 번호나 복구코드로 등록을 해제한 뒤 새 휴대폰을 등록하세요. 둘 다 없으면 회사의
          시스템 관리자에게 초기화를 요청하세요.
        </p>
        <form
          method="post"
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
