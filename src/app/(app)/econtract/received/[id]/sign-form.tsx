"use client";

import { useRouter } from "next/navigation";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import {
  CONSENT_CHOICE_NAMES,
  type ConsentChoice,
  drawnEnough,
  type KakaoPhoneCheck,
  PAD,
  type Party,
  parsePhone,
  REASON_MAX,
  strokePath,
} from "@/modules/econtract/client";
import { signApi } from "../../../../sign/api";
import { IdentityFields } from "../../../../sign/identity";
import { PasswordField } from "../../../../ui-feedback";
import { useTask } from "../../../client-task";
import { contractApi } from "../../api";
import { CodeField } from "../../second-factor";
import { useUnseenPages } from "../../upload-paper";

// 가까운 점은 버려 서명 크기를 줄인다.
const GAP = 4;

function SignaturePad({
  strokes,
  onChange,
}: {
  strokes: number[][];
  onChange: (next: (now: number[][]) => number[][]) => void;
}) {
  const drawing = useRef(false);
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = (value: number, size: number, max: number) =>
      Math.max(0, Math.min(max, Math.round((value / size) * max)));
    return [
      at(event.clientX - box.left, box.width, PAD.width),
      at(event.clientY - box.top, box.height, PAD.height),
    ];
  };
  return (
    <svg
      className="signature-pad"
      viewBox={`0 0 ${PAD.width} ${PAD.height}`}
      role="img"
      aria-label={strokes.length ? "그린 서명" : "서명 그리는 칸. 비어 있음"}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        drawing.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        const start = point(event);
        onChange((now) => [...now, start]);
      }}
      onPointerMove={(event) => {
        if (!drawing.current) return;
        const [x, y] = point(event);
        onChange((now) => {
          const last = now[now.length - 1];
          if (!last || Math.hypot(x - last[last.length - 2], y - last[last.length - 1]) < GAP)
            return now;
          return [...now.slice(0, -1), [...last, x, y]];
        });
      }}
      onPointerUp={() => {
        drawing.current = false;
      }}
      onPointerCancel={() => {
        drawing.current = false;
      }}
    >
      <path d={strokePath(strokes)} />
    </svg>
  );
}

export function SignForm({
  id,
  revision,
  party,
  name,
  recentFor,
  signable,
  batch,
  external = false,
  email = "",
  hasPersonalEmail = false,
  hasHrisPhone = false,
  kakao = false,
  solo = false,
  consentKind = false,
}: {
  id: string;
  revision: number;
  party: Party;
  name: string;
  // 인증 앱 번호를 다시 넣지 않아도 되는 남은 시간(ms). PC 시계가 틀려도 맞도록 서버가 계산한다.
  recentFor: number | null;
  // 거절은 서명할 수 없는 상태에서도 할 수 있다.
  signable: boolean;
  // 여러 계약에 한 번에 서명할 때만 있다. id는 묶음 번호이고 거절은 계약마다 따로 한다.
  batch?: { digest: string; count: number };
  // 회사 계정이 없는 외부인의 화면. 비밀번호 대신 본인 확인을 다시 한다.
  external?: boolean;
  // 서명본을 받을 메일. 직원은 바꿀 수 있고, 외부인은 회사가 적은 주소다.
  email?: string;
  // 직원의 인사기록카드에 개인 이메일이 등록돼 있는지(원문은 버튼 클릭 시 서버 POST로만 조회)
  hasPersonalEmail?: boolean;
  // 직원의 인사기록카드에 휴대폰 번호가 등록돼 있는지(번호 원문은 브라우저로 보내지 않음)
  hasHrisPhone?: boolean;
  // 외부인 계약에서 카카오톡 완료 안내도 함께 보내는지
  kakao?: boolean;
  // 직원 단독 서명 서식인지(C2)
  solo?: boolean;
  // 동의함/동의하지 않음 선택이 필요한 동의서인지(C4)
  consentKind?: boolean;
}) {
  const router = useRouter();
  // 결과는 누른 단추 옆에 보여 준다.
  const signing = useTask();
  const declining = useTask();
  const [done, setDone] = useState(false);
  const busy = signing.busy || declining.busy || done;
  // 계약서 끝까지 내려와야 동의할 수 있다. 키보드로 끝을 지나쳐 이동한 경우도 포함한다.
  const end = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState(false);
  // 올린 PDF 계약서는 쪽마다 실제로 보았는지도 확인한다.
  const unseen = useUnseenPages();
  const ready = read && unseen?.length === 0;
  useEffect(() => {
    if (read) return;
    const look = () => {
      if (end.current && end.current.getBoundingClientRect().top <= window.innerHeight)
        setRead(true);
    };
    look();
    const options = { capture: true, passive: true };
    window.addEventListener("scroll", look, options);
    window.addEventListener("resize", look);
    return () => {
      window.removeEventListener("scroll", look, options);
      window.removeEventListener("resize", look);
    };
  }, [read]);
  const [agreed, setAgreed] = useState(false);
  // 동의서는 미리 선택하지 않고 직원이 직접 고른다(C4).
  const [consentChoice, setConsentChoice] = useState<ConsentChoice | null>(null);
  const [how, setHow] = useState<"drawn" | "typed">("drawn");
  const [strokes, setStrokes] = useState<number[][]>([]);
  const [typed, setTyped] = useState("");
  const [phone, setPhone] = useState(false);
  const chooses = party === "employee" && !external && !batch;
  const [mail, setMail] = useState(email);
  const [mailAgain, setMailAgain] = useState("");
  const mailChanged = mail.trim() !== email;
  const mailWrong = mailAgain.trim() !== "" && mail.trim() !== mailAgain.trim();
  const [wantsKakao, setWantsKakao] = useState(false);
  const [kakaoPhone, setKakaoPhone] = useState("");
  let kakaoPhoneError = "";
  if (chooses && wantsKakao) {
    try {
      parsePhone(kakaoPhone);
    } catch (error) {
      kakaoPhoneError = error instanceof Error ? error.message : "휴대폰 번호를 확인하세요.";
    }
  }
  const kakaoPhoneWrong = wantsKakao && kakaoPhone.trim() !== "" && Boolean(kakaoPhoneError);
  const [loadingEmail, setLoadingEmail] = useState(false);
  const [phoneMatch, setPhoneMatch] = useState<KakaoPhoneCheck | null>(null);
  const validKakaoPhone =
    chooses && wantsKakao && hasHrisPhone && !kakaoPhoneError ? kakaoPhone.trim() : "";
  useEffect(() => {
    setPhoneMatch(null);
    if (!validKakaoPhone) return;
    let active = true;
    const timer = setTimeout(() => {
      void contractApi<{ match: KakaoPhoneCheck }>("check-phone", { id, phone: validKakaoPhone })
        .then((res) => {
          if (active) setPhoneMatch(res.match);
        })
        .catch(() => {
          if (active) setPhoneMatch(null);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, validKakaoPhone]);
  const [reason, setReason] = useState("");
  // 화면을 열어 둔 채 10분이 지나면 번호 칸을 다시 보여 준다.
  const [recent, setRecent] = useState(recentFor !== null);
  useEffect(() => {
    if (recentFor === null) return;
    const timer = setTimeout(() => setRecent(false), Math.max(0, recentFor));
    return () => clearTimeout(timer);
  }, [recentFor]);
  const signed = how === "typed" ? typed.trim() === name.trim() : drawnEnough(strokes);
  const waiting = [
    consentKind && !consentChoice && "동의 여부 선택",
    !agreed && "내용 확인과 서명 동의",
    !signed && (how === "typed" ? "이름 입력" : "서명 그리기"),
    chooses && !mail.trim() && "서명본을 받을 메일",
    chooses && mailChanged && mail.trim() !== mailAgain.trim() && "바꾼 메일 한 번 더 입력",
    chooses && wantsKakao && Boolean(kakaoPhoneError) && "카카오톡을 받을 휴대폰 번호",
    !phone && !external && "시험용 휴대폰 인증",
  ].filter(Boolean);
  return (
    <>
      <div ref={end} />
      {signable && (
        <section className="panel" aria-labelledby="sign-title">
          <h3 id="sign-title">서명</h3>
          <form
            method="post"
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              void signing.run(async () => {
                if (external) {
                  await signApi("sign", {
                    id,
                    expectedRevision: revision,
                    consent: agreed,
                    signature:
                      how === "typed" ? { type: "typed", name: typed } : { type: "drawn", strokes },
                    name: String(data.get("name") ?? ""),
                    phone: String(data.get("phone") ?? ""),
                  });
                  setDone(true);
                  router.refresh();
                  return;
                }
                try {
                  await contractApi(batch ? "sign-batch" : "sign", {
                    id,
                    ...(batch ? { digest: batch.digest } : { expectedRevision: revision }),
                    consent: agreed,
                    signature:
                      how === "typed" ? { type: "typed", name: typed } : { type: "drawn", strokes },
                    password: String(data.get("password") ?? ""),
                    phoneCheck: phone ? "mock" : null,
                    code: party === "company" && !recent ? String(data.get("code") ?? "") : null,
                    ...(consentKind && consentChoice && { consentChoice }),
                    ...(chooses && { deliverTo: mail.trim() }),
                    ...(chooses && wantsKakao && { kakaoPhone: kakaoPhone.trim() }),
                  });
                } catch (error) {
                  // 번호는 한 번만 쓸 수 있어 비우고 다시 받는다.
                  const code = form.elements.namedItem("code");
                  if (code instanceof HTMLInputElement) code.value = "";
                  throw error;
                }
                setDone(true);
                router.refresh();
              });
            }}
          >
            {consentKind && (
              <fieldset>
                <legend>동의 여부 선택 (필수)</legend>
                {(["agreed", "declined"] as const).map((choice) => (
                  <label key={choice} className="contract-person">
                    <input
                      type="radio"
                      name="consentChoice"
                      value={choice}
                      checked={consentChoice === choice}
                      disabled={!ready}
                      required
                      onChange={() => setConsentChoice(choice)}
                    />
                    {CONSENT_CHOICE_NAMES[choice]}
                  </label>
                ))}
                <p className="hint">
                  어느 쪽을 고르셔도 서명은 정상 완료되며 선택하신 내용이 문서에 그대로 기록됩니다.
                </p>
              </fieldset>
            )}
            <label className="consent">
              <input
                type="checkbox"
                checked={agreed}
                disabled={!ready}
                required
                onChange={(event) => setAgreed(event.target.checked)}
              />
              {batch
                ? `공통 본문과 ${batch.count}명의 내용을 모두 확인했고 ${batch.count}건에 서명하는 데 동의합니다.`
                : consentKind
                  ? "위 내용을 확인했고 선택한 동의 여부로 서명하는 데 동의합니다."
                  : "내용을 확인했고 서명에 동의합니다."}
            </label>
            {!ready && (
              <p className="hint">
                {batch ? "공통 본문과 표를" : solo ? "문서를" : "계약서를"} 끝까지 내리면 동의할 수
                있습니다.
                {unseen && unseen.length > 0 && ` 아직 보지 않은 쪽: ${unseen.join(", ")}쪽.`}
              </p>
            )}
            <fieldset>
              <legend>서명 방법</legend>
              <label className="contract-person">
                <input
                  type="radio"
                  name="how"
                  checked={how === "drawn"}
                  onChange={() => setHow("drawn")}
                />
                손가락이나 마우스로 그리기
              </label>
              <label className="contract-person">
                <input
                  type="radio"
                  name="how"
                  checked={how === "typed"}
                  onChange={() => setHow("typed")}
                />
                이름 입력
              </label>
            </fieldset>
            {how === "drawn" ? (
              <div>
                <SignaturePad strokes={strokes} onChange={setStrokes} />
                <button
                  type="button"
                  className="secondary small"
                  disabled={!strokes.length}
                  onClick={() => setStrokes([])}
                >
                  지우기
                </button>
              </div>
            ) : (
              <div className="field">
                <label htmlFor="sign-name">이름 ({name})</label>
                <input
                  id="sign-name"
                  value={typed}
                  maxLength={100}
                  autoComplete="off"
                  onChange={(event) => setTyped(event.target.value)}
                />
                <p className="hint">
                  {solo
                    ? "문서에 적힌 이름과 똑같이 입력하세요."
                    : "계약서에 적힌 이름과 똑같이 입력하세요."}
                </p>
              </div>
            )}
            {chooses && (
              <>
                <div className="field">
                  <label htmlFor="deliver-to">서명본 PDF를 받을 메일</label>
                  <input
                    id="deliver-to"
                    type="email"
                    value={mail}
                    maxLength={254}
                    autoComplete="email"
                    aria-describedby="deliver-note"
                    required
                    onChange={(event) => setMail(event.target.value)}
                  />
                  <p id="deliver-note" className="hint">
                    {solo
                      ? "서명을 마치면 완료본 문서가 이 주소로 갑니다. 퇴사한 뒤에도 보려면 개인 메일을 적으세요. 이 문서에만 쓰며 계약 담당자가 볼 수 있습니다."
                      : "모두 서명하면 임금이 적힌 계약서가 이 주소로 갑니다. 퇴사한 뒤에도 보려면 개인 메일을 적으세요. 이 계약에만 쓰며 계약 담당자가 볼 수 있습니다."}
                  </p>
                  {hasPersonalEmail && (
                    <button
                      type="button"
                      className="secondary small"
                      disabled={busy || loadingEmail}
                      onClick={() => {
                        setLoadingEmail(true);
                        void contractApi<{ email: string | null }>("personal-email", { id })
                          .then((res) => {
                            if (res.email) setMail(res.email);
                          })
                          .catch(() => undefined)
                          .finally(() => setLoadingEmail(false));
                      }}
                    >
                      {loadingEmail ? "불러오는 중..." : "인사기록 개인 이메일 쓰기"}
                    </button>
                  )}
                </div>
                {mailChanged && (
                  <div className="field">
                    <label htmlFor="deliver-again">바꾼 메일 한 번 더 입력</label>
                    <input
                      id="deliver-again"
                      aria-describedby="deliver-again-note"
                      aria-invalid={mailWrong}
                      type="email"
                      value={mailAgain}
                      maxLength={254}
                      autoComplete="off"
                      required
                      onChange={(event) => setMailAgain(event.target.value)}
                    />
                    <p id="deliver-again-note" className="hint">
                      {mailWrong && <strong>위에 적은 메일과 다릅니다. </strong>}잘못 적으면 다른
                      사람이 계약서를 받습니다.
                    </p>
                  </div>
                )}
                <label className="consent">
                  <input
                    type="checkbox"
                    checked={wantsKakao}
                    onChange={(event) => setWantsKakao(event.target.checked)}
                  />
                  완료 안내를 카카오톡으로도 받기 (시험용)
                </label>
                {wantsKakao && (
                  <div className="field">
                    <label htmlFor="deliver-kakao-phone">카카오톡을 받을 휴대폰 번호</label>
                    <input
                      id="deliver-kakao-phone"
                      type="tel"
                      inputMode="tel"
                      value={kakaoPhone}
                      maxLength={20}
                      autoComplete="tel"
                      placeholder="010-1234-5678"
                      aria-describedby="deliver-kakao-note"
                      aria-invalid={kakaoPhoneWrong}
                      required
                      onChange={(event) => setKakaoPhone(event.target.value)}
                    />
                    <p id="deliver-kakao-note" className="hint">
                      {kakaoPhoneWrong && <strong>{kakaoPhoneError} </strong>}
                      {solo
                        ? "서명을 마치면 카카오톡 알림톡(보내지 못하면 문자)으로 완료 안내를 보냅니다. 알림에는 회사명과 문서 이름만 들어갑니다. 버튼을 누르면 로그인 뒤 문서를 보고 PDF를 받을 수 있습니다. 완료본 메일은 항상 보냅니다. 이 번호는 이 문서에만 쓰며 계약 담당자가 볼 수 있습니다."
                        : "모두 서명하면 카카오톡 알림톡(보내지 못하면 문자)으로 완료 안내를 보냅니다. 알림에는 회사명과 계약 이름만 들어가며 금액은 넣지 않습니다. 버튼을 누르면 로그인 뒤 계약서를 보고 PDF를 받을 수 있습니다. 완료본 메일은 항상 보냅니다. 이 번호는 이 계약에만 쓰며 계약 담당자가 볼 수 있습니다."}
                    </p>
                    {!hasHrisPhone && (
                      <p className="hint">
                        인사기록에 등록된 휴대폰 번호가 없어 자동 대조하지 않습니다. 오타가 없는지
                        직접 확인해 주세요.
                      </p>
                    )}
                    {phoneMatch === "matched" && (
                      <p className="hint" role="status">
                        인사기록에 등록된 휴대폰 번호와 일치합니다.
                      </p>
                    )}
                    {phoneMatch === "mismatch" && (
                      <p className="alert warning" role="alert">
                        <strong>인사기록에 등록된 휴대폰 번호와 다릅니다.</strong> 오타가 없는지
                        확인해 주세요. 번호가 바뀌어 그대로 서명하면 계약은 정상 완료되지만 카카오톡
                        자동 발송은 보류되며, 담당 HR이 개별 확인 후 안내합니다.
                      </p>
                    )}
                    {phoneMatch === "unverified" && (
                      <p className="alert warning" role="alert">
                        <strong>인사기록 번호와 대조할 수 없습니다.</strong> 서명은 정상 완료되지만
                        카카오톡 자동 발송은 보류되며, 담당 HR이 확인 후 안내합니다.
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            {external && email && (
              <p>
                모두 서명하면 서명본 PDF를 <strong>{email}</strong>로 보냅니다
                {kakao && " (카카오톡 알림톡으로도 완료 안내를 보냅니다)"}. 주소가 다르면 서명하지
                말고 계약을 보낸 회사에 알려 주세요.
              </p>
            )}
            {external && (
              <>
                <p>서명하기 전에 본인 확인을 한 번 더 합니다.</p>
                <IdentityFields id="identity" />
              </>
            )}
            {!external && (
              <div className="field">
                <label htmlFor="sign-password">비밀번호 다시 입력</label>
                <PasswordField
                  id="sign-password"
                  label="비밀번호"
                  name="password"
                  autoComplete="current-password"
                  maxLength={72}
                  required
                />
              </div>
            )}
            {party === "company" &&
              (recent ? (
                <p className="hint">
                  방금 인증 앱으로 확인해 번호를 다시 넣지 않아도 됩니다. 확인한 뒤 10분 동안입니다.
                </p>
              ) : (
                <CodeField id="sign-code" label="인증 앱의 새 6자리 번호" />
              ))}
            {!external && (
              <div>
                <button
                  type="button"
                  className="secondary"
                  aria-describedby="phone-state"
                  onClick={() => setPhone(true)}
                >
                  휴대폰으로 인증하기 (시험용)
                </button>
                <p id="phone-state" role="status">
                  {phone ? "시험용 휴대폰 인증을 마쳤습니다." : ""}
                </p>
                <p className="hint">
                  실제 본인인증을 하지 않고 순서만 확인합니다. 문자를 보내지 않으며 비용도 없습니다.
                </p>
              </div>
            )}
            {waiting.length > 0 && <p id="sign-note">남은 일: {waiting.join(", ")}</p>}
            <button
              type="submit"
              disabled={busy || waiting.length > 0}
              aria-describedby={waiting.length ? "sign-note" : undefined}
            >
              {batch ? `${batch.count}건 모두 서명하기` : "서명하기"}
            </button>
            {signing.notice}
            <p className="hint">
              서명한 시각, {external ? "이름" : "계정"}, 접속 주소와 브라우저 종류를 암호화해
              기록하며 계약 담당자가 확인할 수 있습니다.
            </p>
          </form>
        </section>
      )}
      {!batch && (
        <details className="workspace-help">
          <summary>서명하지 않고 거절하기</summary>
          {consentKind && (
            <p className="alert warning">
              동의를 거부하시려면 위에서 ‘동의하지 않음’을 고르고 서명하세요. 이 기능은 문서 내용
              오류 등으로 요청 자체를 돌려보낼 때만 사용합니다.
            </p>
          )}
          <p>거절하면 이 요청은 끝나며 되돌릴 수 없습니다. 사유는 계약 담당자만 봅니다.</p>
          <form
            method="post"
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void declining.run(async () => {
                if (external) await signApi("decline", { id, expectedRevision: revision, reason });
                else await contractApi("decline", { id, expectedRevision: revision, reason });
                setDone(true);
                router.push(external ? "/sign?done=declined" : "/econtract/received?declined=1");
              });
            }}
          >
            <div className="field">
              <label htmlFor="decline-reason">거절 사유 (필수, {REASON_MAX}자까지)</label>
              <textarea
                id="decline-reason"
                value={reason}
                maxLength={REASON_MAX}
                rows={3}
                required
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            <button type="submit" className="danger" disabled={busy || !reason.trim()}>
              거절하기
            </button>
            {declining.notice}
          </form>
        </details>
      )}
    </>
  );
}
