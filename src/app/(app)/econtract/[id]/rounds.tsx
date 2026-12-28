import type { ContractSigning } from "@/modules/econtract";
import {
  CONSENT_CHOICE_NAMES,
  type ContractStatus,
  counterpart,
  isWaiting,
  type KakaoPhoneCheck,
  partyName,
  showPhone,
} from "@/modules/econtract/client";
import { formatAt } from "../../shell";
import { SignatureView } from "../signature-view";

type Round = Awaited<ReturnType<ContractSigning["rounds"]>>[number];

const PHONE_BADGE: Record<KakaoPhoneCheck, { label: string; tone: string }> = {
  matched: { label: "인사기록 번호 일치", tone: "success" },
  mismatch: { label: "인사기록 번호 불일치 · 개별 확인 필요", tone: "danger" },
  unverified: { label: "인사기록 번호 대조 불가 · 개별 확인 필요", tone: "danger" },
  unregistered: { label: "인사기록 휴대폰 번호 미등록", tone: "" },
};

function RoundRecord({
  round,
  timezone,
  external,
  kakaoPhoneStatus,
}: {
  round: Round;
  timezone: string;
  external: boolean;
  kakaoPhoneStatus?: KakaoPhoneCheck;
}) {
  return (
    <>
      <p>
        {formatAt(round.requestedAt, timezone)} 요청 · 기한 {round.dueOn}
      </p>
      {round.signatures.length > 0 && (
        <ul className="signature-list">
          {round.signatures.map((s) => (
            <li key={s.party}>
              <p>
                <strong>
                  {partyName(s.party, external)} · {s.name}
                </strong>
                {s.consentChoice && (
                  <>
                    {" "}
                    <span
                      className={`badge ${s.consentChoice === "agreed" ? "success" : "warning"}`}
                    >
                      {CONSENT_CHOICE_NAMES[s.consentChoice]}
                    </span>
                  </>
                )}
                <span className="muted"> {formatAt(s.signedAt, timezone)}</span>
              </p>
              <SignatureView signature={s.signature} name={s.name} />
              <p className="hint">
                {s.checks.link
                  ? "안내 링크 · 시험용 본인 확인(이름·휴대폰 번호 대조)"
                  : "비밀번호 · 시험용 휴대폰 인증"}
                {s.checks.secondFactor && " · 인증 앱"}
                {s.batch && " · 공통 본문과 변동 내용 표로 일괄 서명"} / {s.browser} / 접속 주소{" "}
                {s.ip ?? "확인 안 됨"}
              </p>
              {s.deliverTo && <p className="hint">서명본을 받을 메일 {s.deliverTo}</p>}
              {s.kakaoPhone &&
                (() => {
                  const check = kakaoPhoneStatus ?? s.kakaoPhoneCheck;
                  return (
                    <p className="hint">
                      완료 안내를 받을 카카오톡 번호 {showPhone(s.kakaoPhone)}
                      {check && (
                        <>
                          {" "}
                          <span className={`badge ${PHONE_BADGE[check].tone}`}>
                            {PHONE_BADGE[check].label}
                          </span>
                        </>
                      )}
                    </p>
                  );
                })()}
              <p className="hint contract-hash">내용 해시 {s.hash}</p>
            </li>
          ))}
        </ul>
      )}
      {round.closure && (
        <p>
          <strong>{round.closure.kind === "declined" ? "거절" : "요청 취소"}</strong>{" "}
          <span className="muted">{formatAt(round.closure.at, timezone)}</span>
          <br />
          <span className="helpdesk-text">{round.closure.reason}</span>
        </p>
      )}
    </>
  );
}

// 지금 요청의 진행과 지난 요청의 기록. 지난 서명은 새 판에 이어지지 않는다.
export function ContractRounds({
  rounds,
  revision,
  status,
  timezone,
  external,
  kakaoPhoneStatus,
}: {
  rounds: Round[];
  revision: number;
  status: ContractStatus;
  timezone: string;
  external: boolean;
  kakaoPhoneStatus?: KakaoPhoneCheck;
}) {
  const current = rounds.find((r) => r.revision === revision);
  const past = rounds.filter((r) => r !== current);
  return (
    <>
      {current && (
        <section className="panel" aria-labelledby="progress-title">
          <h3 id="progress-title">서명 진행</h3>
          <RoundRecord
            round={current}
            timezone={timezone}
            external={external}
            kakaoPhoneStatus={kakaoPhoneStatus}
          />
          {isWaiting(status) && (
            <p>
              지금은{" "}
              <strong>{status === "requested" ? "회사 서명자" : counterpart(external)}</strong>의
              차례입니다. 지금은 시험용이라 실제로 발송되지 않으니 직접 알려 주세요.
            </p>
          )}
          {current.signatures.length > 0 && (
            <p className="hint">접속 주소는 시험 단계에서 참고용입니다.</p>
          )}
        </section>
      )}
      {past.length > 0 && (
        <details className="workspace-help">
          <summary>지난 요청 {past.length}건</summary>
          {past.map((round) => (
            <section key={round.revision}>
              <h4>{round.revision}판</h4>
              <RoundRecord round={round} timezone={timezone} external={external} />
            </section>
          ))}
        </details>
      )}
    </>
  );
}
