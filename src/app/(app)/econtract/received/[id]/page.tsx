import { myEmployeeId, SecondFactor } from "@/modules/auth";
import {
  ContractDocuments,
  ContractSigning,
  companyTime,
  contractConsents,
  identityAvailable,
} from "@/modules/econtract";
import {
  bodyChanges,
  CONSENT_CHOICE_NAMES,
  counterpart,
  isConsentKind,
  isPerformanceDbKind,
  isSoloKind,
  isWaiting,
  PERFORMANCE_DB_NOTICE,
  partyName,
} from "@/modules/econtract/client";
import { recordCards } from "@/modules/hris";
import { formatAt, loadShell } from "../../../shell";
import { ContractHeading } from "../../[id]/heading";
import { DocumentPanel } from "../../document-panel";
import { ContractPaper } from "../../paper";
import { SecondFactorGate } from "../../second-factor";
import { SignatureView } from "../../signature-view";
import { ReceivedBadge } from "../../status";
import { UploadPaper } from "../../upload-paper";
import { contractView, PRIVATE_META } from "../../view";
import { SignForm } from "./sign-form";
import { ConsentWithdrawalRequest } from "./withdrawal-request";

export const metadata = { title: "계약 확인과 서명 · HR 플랫폼", ...PRIVATE_META };

export default async function ReceivedContractPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const shell = await loadShell();
  if (!shell.modules.includes("econtract")) return null;
  const { id } = await params;
  const { data, error } = await contractView(shell.session, async (tx) => {
    const contract = await new ContractSigning().get(tx, id);
    const empId =
      contract.party === "employee" && !contract.external && contract.turn && contract.signersOk
        ? await myEmployeeId(tx)
        : null;
    const lookup = empId
      ? await recordCards.contactFor(tx, empId, ["phone", "personalEmail"])
      : null;
    return {
      ...contract,
      // 원문 번호·이메일은 SSR에 싣지 않고 유무(또는 대조 오류 여부)만 내려 필요 시 POST로 조회한다.
      hasHrisPhone:
        lookup?.status === "error" || (lookup?.status === "ok" && Boolean(lookup.phone)),
      hasPersonalEmail: lookup?.status === "ok" && Boolean(lookup.personalEmail),
      factor: await new SecondFactor().state(tx, shell.session),
      recent: await new SecondFactor().recentUntil(tx, shell.session),
      document: await new ContractDocuments().info(tx, id),
      withdrawal:
        isConsentKind(contract.snapshot.kind) &&
        contract.status === "completed" &&
        contract.consentChoice === "agreed"
          ? await contractConsents.withdrawal(tx, id)
          : null,
      at: await companyTime(tx),
    };
  });
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href="/econtract/received">받은 계약</a>
      </p>
    );
  const { snapshot, party, turn } = data;
  const { system, values, template, content } = snapshot;
  const solo = isSoloKind(snapshot.kind);
  const consent = isConsentKind(snapshot.kind);
  const perfDb = isPerformanceDbKind(snapshot.kind);
  const identity = identityAvailable();
  const changes = bodyChanges(content, snapshot.base);
  const needsSetup = party === "company" && data.factor === "setup";
  return (
    <>
      <div className="workspace-section-head">
        <ContractHeading
          title={turn ? `${template.name}에 서명해 주세요` : template.name}
          status={data.status}
        >
          <ReceivedBadge contract={data} />{" "}
          {data.status === "completed" && data.consentChoice && (
            <>
              <span className={`badge ${data.consentChoice === "agreed" ? "success" : "warning"}`}>
                {CONSENT_CHOICE_NAMES[data.consentChoice]}
              </span>{" "}
            </>
          )}
          <span className="muted">
            {system.회사명} · {data.employeeName} · {data.revision}판 ·{" "}
            {solo
              ? "직원 단독 서명"
              : `회사 서명자 ${values["회사 서명자 직함"]} ${system["회사 서명자"]}`}
          </span>
        </ContractHeading>
        <a href="/econtract/received">받은 계약</a>
      </div>

      {data.status === "completed" && (
        <p className="alert success">
          <strong>{solo ? "서명을 완료했습니다." : "두 사람이 모두 서명했습니다."}</strong>{" "}
          {data.consentChoice && `동의 선택: ${CONSENT_CHOICE_NAMES[data.consentChoice]}. `}
          완료된 {solo ? "문서는" : "계약은"} 바꿀 수 없습니다. 서명본 PDF를{" "}
          {solo ? "메일로 보내며" : "두 사람의 메일로 보내며"}, 카카오톡 수신을 고른 경우 알림톡도
          함께 보냅니다(지금은 시험용이라 실제로 보내지 않습니다). 안내가 오지 않거나 링크만 오면
          여기서 내려받아 보관하세요.
        </p>
      )}
      {perfDb && <p className="alert warning">{PERFORMANCE_DB_NOTICE}</p>}
      {data.document && (
        <DocumentPanel
          id={data.id}
          number={data.document.number}
          reasonRequired={data.document.reasonRequired}
        />
      )}
      {data.status === "expired" && (
        <p className="alert warning">
          서명 기한({data.dueOn})이 지나 서명할 수 없습니다. 계속 진행하려면 계약 담당자에게 다시
          요청해 달라고 하세요.
        </p>
      )}
      {data.status === "company_signed" && party === "company" && (
        <p className="alert success">
          서명했습니다. 이제 {counterpart(data.external)}이 {data.dueOn}까지 서명합니다. 모두
          서명하면 여기서 PDF를 받을 수 있습니다.
        </p>
      )}
      {isWaiting(data.status) && !data.signersOk && (
        <p className="alert danger">
          {solo ? "직원의" : data.external ? "회사 서명자" : "회사 서명자나 직원"} 계정을 쓸 수 없어
          서명할 수 없습니다. 계약 담당자에게 알려 주세요.
        </p>
      )}
      {turn && (
        <p>
          기한은 {data.dueOn} 밤 12시(24:00, 회사 시간)까지입니다. 아래{" "}
          {solo ? "문서를" : "계약서를"} 끝까지 읽은 뒤 서명하세요.
        </p>
      )}

      {changes && (
        <p className="alert warning">
          담당자가 이 계약의 본문을 서식과 다르게 고쳤습니다. 아래에 표시된 조항을 꼭 확인하세요. 이
          표시는 회사 서명자와 계약을 관리하는 사람에게만 보입니다.
          {changes.dropped.length > 0 && (
            <>
              {" "}
              <strong>필수 조항에서 빼거나 이름을 바꾼 칸: {changes.dropped.join(", ")}.</strong> 그
              내용이 본문이나 새 칸에 있는지 확인하세요.
            </>
          )}
        </p>
      )}
      {snapshot.upload ? (
        <UploadPaper
          title={template.name}
          pages={snapshot.upload.pages}
          src={`/api/econtract/page?view=received&id=${data.id}`}
          marks={snapshot.upload.marks}
          signed={data.signatures.map((s) => ({
            party: s.party,
            name: s.name,
            signature: s.signature,
            on: formatAt(s.signedAt, shell.timezone).slice(0, 10),
          }))}
          mine={turn ? party : undefined}
          viewer={`${shell.session.email} · ${data.at}`}
        />
      ) : (
        <ContractPaper
          changes={changes}
          title={template.name}
          content={content}
          kind={snapshot.kind}
          values={{ ...system, ...values }}
          marks={false}
          numbered={!snapshot.legacy}
          viewer={`${shell.session.email} · ${data.at}`}
        />
      )}

      {data.signatures.length > 0 && (
        <section className="panel" aria-labelledby="signed-title">
          <h3 id="signed-title">받은 서명</h3>
          <ul className="signature-list">
            {data.signatures.map((s) => (
              <li key={s.party}>
                <p>
                  <strong>
                    {partyName(s.party, data.external)} · {s.name}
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
                  <span className="muted"> {formatAt(s.signedAt, shell.timezone)}</span>
                </p>
                <SignatureView signature={s.signature} name={s.name} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {turn && !identity && (
        <p className="alert warning">
          휴대폰 본인인증이 연결되지 않아 지금은 서명할 수 없습니다. 거절은 할 수 있습니다.
        </p>
      )}
      {turn && identity && needsSetup && (
        <SecondFactorGate state="setup" purpose="회사를 대표해 서명하려면" />
      )}
      {turn && (
        <SignForm
          key={data.revision}
          id={data.id}
          revision={data.revision}
          party={party}
          name={data.name}
          email={shell.session.email}
          hasPersonalEmail={data.hasPersonalEmail}
          hasHrisPhone={data.hasHrisPhone}
          recentFor={data.recent ? data.recent.getTime() - Date.now() : null}
          signable={identity && data.signersOk && !needsSetup}
          solo={solo}
          consentKind={consent}
        />
      )}
      {consent && data.status === "completed" && data.consentChoice === "agreed" && (
        <ConsentWithdrawalRequest
          id={data.id}
          withdrawal={
            data.withdrawal
              ? {
                  status: data.withdrawal.status,
                  requestedAt: formatAt(data.withdrawal.requestedAt, shell.timezone),
                  resolvedAt: data.withdrawal.resolvedAt
                    ? formatAt(data.withdrawal.resolvedAt, shell.timezone)
                    : null,
                  requestNote: data.withdrawal.requestNote,
                  legalReason: data.withdrawal.legalReason,
                }
              : null
          }
        />
      )}
    </>
  );
}
