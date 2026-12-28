import { redirect } from "next/navigation";
import { SecondFactor, todayOf } from "@/modules/auth";
import {
  ContractDocuments,
  ContractDrafts,
  ContractSigning,
  companyTime,
  contractConsents,
  contractExpiry,
  contractViews,
  testLinkAvailable,
} from "@/modules/econtract";
import {
  type Area,
  areaOf,
  BASE,
  bodyChanges,
  CONSENT_CHOICE_NAMES,
  CONSENT_WITHDRAWAL_HR_NOTICE,
  compareKakaoPhone,
  counterpart,
  EXPIRY_ACTION_NAMES,
  expiryUrgency,
  externalChannel,
  externalLabel,
  externalListName,
  FIXED_TERM_NOTICE,
  isConsentKind,
  isEditable,
  isKakaoPhoneHeld,
  isPerformanceDbKind,
  isSoloKind,
  isWaiting,
  PERFORMANCE_DB_NOTICE,
  personLabel,
  REOPENABLE,
  showPhone,
  WITHDRAWAL_STATUS_NAMES,
} from "@/modules/econtract/client";
import { recordCards } from "@/modules/hris";
import { formatAt, loadShell } from "../../shell";
import { DraftActions, RecallAction } from "../[id]/actions";
import { Deliveries } from "../[id]/deliveries";
import { ExternalPanel } from "../[id]/external-panel";
import { ContractHeading } from "../[id]/heading";
import { ContractRounds } from "../[id]/rounds";
import { WithdrawalResolveForm } from "../[id]/withdrawal-resolve";
import { mayUse } from "../area";
import { DocumentPanel } from "../document-panel";
import { ExpiryActions } from "../expiry-actions";
import { fieldId } from "../field-id";
import { ContractPaper } from "../paper";
import { SecondFactorGate } from "../second-factor";
import { StatusBadge } from "../status";
import { UploadPaper } from "../upload-paper";
import { contractView } from "../view";

export async function ContractView({
  area,
  params,
}: {
  area: Area;
  params: Promise<{ id: string }>;
}) {
  const shell = await loadShell();
  const { id } = await params;
  // 메일이나 PDF 확인의 링크가 다른 구역을 가리키면 그쪽 화면으로 보낸다.
  const other: Area = area === "hr" ? "business" : "hr";
  if (!mayUse(shell, area)) {
    if (mayUse(shell, other)) redirect(`${BASE[other]}/${encodeURIComponent(id)}`);
    return null;
  }
  const base = BASE[area];
  const { data, error } = await contractView(shell.session, async (tx) => {
    const draft = await new ContractDrafts().get(tx, id);
    const rounds = await new ContractSigning().rounds(tx, id);
    const currentRound = rounds.find((r) => r.revision === draft.currentRevision);
    const empSign = currentRound?.signatures.find((s) => s.party === "employee");
    // 직원 카카오톡 번호가 실제로 적혀 있을 때만 인사기록 대조 조회를 수행한다(불필요한 타인 복호화 방지).
    const hrisPhoneLookup =
      !draft.snapshot.external && draft.employeeId && empSign?.kakaoPhone
        ? await recordCards.contactFor(tx, draft.employeeId, ["phone"])
        : null;
    return {
      ...draft,
      hrisPhoneLookup,
      today: await todayOf(tx),
      rounds,
      factor: await new SecondFactor().state(tx, shell.session),
      document: await new ContractDocuments().info(tx, id),
      link: await contractViews.link(tx, id),
      history: await new ContractDocuments().history(tx, id),
      expiryHistory: await contractExpiry.history(tx, id),
      withdrawal:
        isConsentKind(draft.snapshot.kind) &&
        draft.status === "completed" &&
        draft.consentChoice === "agreed"
          ? await contractConsents.withdrawal(tx, id)
          : null,
      at: await companyTime(tx),
    };
  });
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href={base}>계약 목록</a>
      </p>
    );
  const { summary, snapshot, missing } = data;
  if (areaOf(snapshot.kind) !== area) redirect(`${BASE[other]}/${data.id}`);
  const { system, content, values, template } = snapshot;
  const { external } = snapshot;
  const outside = Boolean(external);
  const solo = isSoloKind(snapshot.kind);
  const perfDb = isPerformanceDbKind(snapshot.kind);
  const employee = external
    ? externalListName(external)
    : personLabel(system["직원 이름"], system.사번);
  // 계약서 본문과 같은 이름을 보여 준다. 예전 형식에는 이름이 없어 현재 이름을 쓴다.
  const signer = solo
    ? ""
    : personLabel(system["회사 서명자"] || summary.signerName, summary.signerEmpNo);
  const signable = summary.partiesOk && (solo || Boolean(signer));
  const title = solo ? "" : values["회사 서명자 직함"];
  const changes = bodyChanges(content, snapshot.base);
  const current = data.rounds.find((r) => r.revision === data.currentRevision);
  // DB에 저장된 종료일이 있는 완료 계약만 만료 처리 대상이다(E1·E2).
  const expiresOn = data.expiresOn;
  const daysLeft = expiresOn
    ? Math.round(
        (Date.parse(`${expiresOn}T00:00:00Z`) - Date.parse(`${data.today}T00:00:00Z`)) / 86_400_000,
      )
    : null;
  const latestExpiry = data.expiryHistory[0] ?? null;
  const expiryResolved = latestExpiry?.action === "renewed" || latestExpiry?.action === "ended";
  const addDays = (date: string, days: number) => {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  };
  const employeeSign = current?.signatures.find((s) => s.party === "employee");
  const employeeInactive = Boolean(!external && data.document?.reasonRequired);
  const livePhoneCheck =
    !external && employeeSign?.kakaoPhone
      ? data.hrisPhoneLookup?.status === "error"
        ? "unverified"
        : data.hrisPhoneLookup?.status === "ok"
          ? compareKakaoPhone(employeeSign.kakaoPhone, data.hrisPhoneLookup.phone)
          : "unregistered"
      : null;
  const kakaoPhoneHeld = Boolean(
    livePhoneCheck && isKakaoPhoneHeld(employeeSign?.kakaoPhoneCheck, livePhoneCheck),
  );
  const kakaoDelivered = data.history.deliveries.some(
    (d) =>
      d.kind === "completed" &&
      d.party === "employee" &&
      d.channel === "kakao" &&
      (d.status === "sent" || d.status === "mocked"),
  );
  const kakaoPhoneResolved = Boolean(
    !employeeInactive &&
      !kakaoDelivered &&
      (employeeSign?.kakaoPhoneCheck === "mismatch" ||
        employeeSign?.kakaoPhoneCheck === "unverified") &&
      livePhoneCheck === "matched",
  );
  const phoneDisplayStatus = livePhoneCheck
    ? kakaoPhoneHeld
      ? livePhoneCheck === "mismatch"
        ? "mismatch"
        : livePhoneCheck === "unverified" || employeeSign?.kakaoPhoneCheck === "unverified"
          ? "unverified"
          : "mismatch"
      : livePhoneCheck
    : undefined;
  const completedRecipients =
    data.status === "completed"
      ? [
          ...(!solo ? ["회사 서명자 (메일): 로그인 메일"] : []),
          external
            ? `상대방 (메일): ${external.email}`
            : employeeInactive
              ? employeeSign?.deliverTo
                ? `직원 (메일): ${employeeSign.deliverTo} (로그인 메일과 같으면 발송 안 함)`
                : "직원 (메일): 계정 중지·퇴사로 자동 발송 안 함 (직접 전달)"
              : `직원 (메일): ${employeeSign?.deliverTo ?? "로그인 메일"}`,
          ...(external && externalChannel(external) !== "email"
            ? [`상대방 (카카오톡): ${showPhone(external.phone)}`]
            : !external && employeeSign?.kakaoPhone
              ? [
                  employeeInactive
                    ? "직원 (카카오톡): 계정 중지·퇴사로 발송 안 함"
                    : kakaoPhoneHeld
                      ? `직원 (카카오톡): ${showPhone(employeeSign.kakaoPhone)} (${
                          phoneDisplayStatus === "unverified"
                            ? "인사기록 번호 대조 불가"
                            : "인사기록 번호 불일치"
                        } · 발송 보류 · 개별 확인 필요)`
                      : `직원 (카카오톡): ${showPhone(employeeSign.kakaoPhone)}`,
                ]
              : []),
        ]
      : null;
  return (
    <>
      <div className="workspace-section-head">
        <ContractHeading
          title={`${external ? externalLabel(external) : system["직원 이름"]} ${template.name}`}
          status={data.status}
        >
          <StatusBadge contract={summary} /> <span className="muted">{data.revision}판</span>
        </ContractHeading>
        <a href={base}>계약 목록</a>
      </div>

      {data.status === "completed" && (
        <p className="alert success">
          <strong>{solo ? "직원이 서명을 완료했습니다." : "두 사람이 모두 서명했습니다."}</strong>{" "}
          {data.consentChoice && `동의 선택: ${CONSENT_CHOICE_NAMES[data.consentChoice]}. `}
          완료된 문서는 고치거나 취소할 수 없습니다.
        </p>
      )}
      {perfDb && <p className="alert warning">{PERFORMANCE_DB_NOTICE}</p>}
      {data.withdrawal && (
        <section className="panel" aria-labelledby="consent-withdrawal-title">
          <div className="workspace-section-head">
            <div>
              <h3 id="consent-withdrawal-title">동의 철회 요청</h3>
              <p className="muted">
                요청 {formatAt(data.withdrawal.requestedAt, shell.timezone)}
                {data.withdrawal.resolvedAt &&
                  ` · 처리 ${formatAt(data.withdrawal.resolvedAt, shell.timezone)}`}
                {data.withdrawal.resolverEmail && ` · ${data.withdrawal.resolverEmail}`}
              </p>
            </div>
            <span
              className={`badge ${
                data.withdrawal.status === "requested"
                  ? "danger"
                  : data.withdrawal.status === "stopped_deleted"
                    ? "success"
                    : "info"
              }`}
            >
              {data.withdrawal.status === "requested"
                ? "처리 필요"
                : WITHDRAWAL_STATUS_NAMES[data.withdrawal.status]}
            </span>
          </div>
          {data.withdrawal.requestNote && (
            <p className="helpdesk-text">
              <strong>직원 메모:</strong> {data.withdrawal.requestNote}
            </p>
          )}
          {data.withdrawal.status === "requested" ? (
            <>
              <p className="alert">{CONSENT_WITHDRAWAL_HR_NOTICE}</p>
              {data.factor === "ready" ? (
                <WithdrawalResolveForm id={data.id} />
              ) : (
                <SecondFactorGate state={data.factor} purpose="동의 철회 요청을 처리하려면" />
              )}
            </>
          ) : (
            <>
              {data.withdrawal.legalReason && (
                <p className="helpdesk-text">
                  <strong>직원에게 안내된 법령·보관 사유:</strong> {data.withdrawal.legalReason}
                </p>
              )}
              {data.withdrawal.hrNote && (
                <p className="hint helpdesk-text">HR 내부 메모: {data.withdrawal.hrNote}</p>
              )}
              <p className="hint">다른 모듈에 동의 철회 이벤트가 기록되었습니다.</p>
            </>
          )}
        </section>
      )}
      {kakaoPhoneHeld && employeeSign?.kakaoPhone && (
        <p className="alert danger" role="alert">
          <strong>
            {phoneDisplayStatus === "unverified"
              ? "인사기록 번호 대조 불가 · 개별 확인 필요:"
              : "인사기록 번호 불일치 · 개별 확인 필요:"}
          </strong>{" "}
          {phoneDisplayStatus === "unverified"
            ? `저장된 인사기록카드의 휴대폰 번호를 읽을 수 없어 직원이 적은 카카오톡 번호(${showPhone(employeeSign.kakaoPhone)})를 대조하지 못했습니다. 키 설정과 번호를 개별 확인한 뒤 안내하세요.`
            : `직원이 적은 카카오톡 번호(${showPhone(employeeSign.kakaoPhone)})가 인사기록카드 휴대폰 번호와 다릅니다. 오타나 번호 변경 여부를 직원에게 개별 확인한 뒤 안내하세요.`}{" "}
          확인 전에는 카카오톡 알림톡을 자동으로 보내지 않습니다(완료본 메일은 정상 발송).
          {data.employeeId && shell.modules.includes("hris") && (
            <>
              {" "}
              <a href={`/hris/cards/${data.employeeId}`}>인사기록카드 확인</a>
            </>
          )}
        </p>
      )}
      {kakaoPhoneResolved && (
        <p className="alert success">
          서명 당시 인사기록 번호와 달랐으나 현재 인사기록과 일치합니다. 필요하면 아래 ‘다시
          보내기’로 보류된 카카오톡 완료 안내를 보낼 수 있습니다.
        </p>
      )}
      {data.status === "completed" && expiresOn && daysLeft !== null && (
        <section className="panel" aria-labelledby="expiry-title">
          <div className="workspace-section-head">
            <div>
              <h3 id="expiry-title">계약 만료·갱신</h3>
              <p className="muted">계약 종료일 {expiresOn}</p>
            </div>
            {!expiryResolved && (
              <span className={`badge ${expiryUrgency(daysLeft).tone}`}>
                {expiryUrgency(daysLeft).label}
              </span>
            )}
          </div>
          {snapshot.kind === "fixed-term" && <p className="alert warning">{FIXED_TERM_NOTICE}</p>}
          {latestExpiry?.action === "renewed" && latestExpiry.renewedDocumentId && (
            <p className="alert success">
              갱신 초안을 만들었습니다.{" "}
              <a href={`${base}/${latestExpiry.renewedDocumentId}`}>갱신 계약 보기</a>
            </p>
          )}
          {latestExpiry?.action === "ended" && (
            <p className="alert">만료 종료로 처리된 계약입니다.</p>
          )}
          {latestExpiry?.action === "snoozed" && latestExpiry.remindOn && (
            <p className="muted">
              {latestExpiry.remindOn}에 곧 끝나는 계약 목록에서 다시 알립니다.
            </p>
          )}
          {!expiryResolved &&
            (data.factor === "ready" ? (
              <ExpiryActions
                id={data.id}
                area={area}
                upload={Boolean(snapshot.upload)}
                external={outside}
                partiesOk={summary.partiesOk}
                tomorrow={addDays(data.today, 1)}
                maxRemindOn={addDays(data.today, 365)}
                defaultRemindOn={addDays(data.today, 14)}
              />
            ) : (
              <SecondFactorGate
                state={data.factor}
                purpose="만료 계약을 갱신·종료·나중에 처리하려면"
              />
            ))}
          {data.expiryHistory.length > 0 && (
            <details className="workspace-help">
              <summary>만료 처리 기록 {data.expiryHistory.length}건</summary>
              <ul>
                {data.expiryHistory.map((item) => (
                  <li key={item.id}>
                    {formatAt(item.actedAt, shell.timezone)} · {EXPIRY_ACTION_NAMES[item.action]}
                    {item.remindOn && ` (${item.remindOn})`}
                    {item.actorEmail && ` · ${item.actorEmail}`}
                    {item.renewedDocumentId && (
                      <>
                        {" · "}
                        <a href={`${base}/${item.renewedDocumentId}`}>갱신 계약</a>
                      </>
                    )}
                    {item.note && <span className="helpdesk-text"> · 메모: {item.note}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      {data.document && (
        <DocumentPanel
          id={data.id}
          number={data.document.number}
          reasonRequired={data.document.reasonRequired}
        />
      )}
      {data.history.downloads.length > 0 && (
        <details className="workspace-help">
          <summary>내려받은 기록 {data.history.downloads.length}건 (최근 50건까지)</summary>
          <ul>
            {data.history.downloads.map((d) => (
              <li key={d.id}>
                {formatAt(d.at, shell.timezone)} · {d.email}
                {d.reason && <span className="helpdesk-text"> · 대신 받은 사유: {d.reason}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {REOPENABLE.includes(data.status) && (
        <p className="alert warning">
          {data.status === "expired"
            ? `서명 기한(${summary.dueOn})이 지나 요청이 끝났습니다.`
            : data.status === "declined"
              ? "서명자가 거절해 요청이 끝났습니다. 아래 사유를 확인하세요."
              : "서명 요청을 취소했습니다."}{" "}
          {signable && "내용을 고쳐 저장하면 새 판이 되고 다시 요청할 수 있습니다."}
        </p>
      )}
      {(isEditable(data.status) || isWaiting(data.status)) && !signable && (
        <p className="alert danger">
          {solo
            ? "직원이 퇴사했거나 계정을 쓸 수 없습니다."
            : signer
              ? outside
                ? "회사 서명자가 퇴사했거나 계정을 쓸 수 없습니다."
                : "직원이나 회사 서명자가 퇴사했거나 계정을 쓸 수 없습니다."
              : "회사 서명자의 이름이 없는 예전 계약입니다."}
          {data.status === "draft"
            ? " 이 초안을 취소하고 새로 작성하세요."
            : isWaiting(data.status)
              ? " 서명할 수 없으니 요청을 취소하고 새로 작성하세요."
              : " 새 계약으로 작성하세요."}
        </p>
      )}
      {data.status === "draft" && signable && missing.length > 0 && (
        <section className="alert warning" aria-labelledby="missing-title">
          <h3 id="missing-title">빠진 항목 {missing.length}개</h3>
          <p>모두 채워야 서명을 요청할 수 있습니다. 이름을 누르면 바로 고칠 수 있습니다.</p>
          <ul className="contract-missing">
            {missing.map((name) => (
              <li key={name}>
                <a
                  href={
                    snapshot.upload
                      ? `${base}/${data.id}/edit`
                      : `${base}/${data.id}/edit#${fieldId(content, name, snapshot.kind)}`
                  }
                >
                  {name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ContractRounds
        rounds={data.rounds}
        revision={data.currentRevision}
        status={data.status}
        timezone={shell.timezone}
        external={outside}
        kakaoPhoneStatus={phoneDisplayStatus}
      />
      {external && (
        <ExternalPanel
          id={data.id}
          external={external}
          link={
            data.link && {
              locked: data.link.locked,
              issuedAt: formatAt(data.link.issuedAt, shell.timezone),
            }
          }
          testable={
            testLinkAvailable() &&
            data.factor === "ready" &&
            (data.status === "completed" || data.status === "company_signed")
          }
        />
      )}
      {(data.history.deliveries.length > 0 ||
        isWaiting(data.status) ||
        data.status === "completed") && (
        <Deliveries
          id={data.id}
          batchId={data.batchId}
          external={outside}
          solo={solo}
          recipients={completedRecipients}
          rows={data.history.deliveries.map((d) => ({ ...d, at: formatAt(d.at, shell.timezone) }))}
          sendable={
            data.factor === "ready" &&
            (data.status === "completed" || (isWaiting(data.status) && summary.partiesOk))
          }
        />
      )}
      <section className="panel">
        <h3>서명자</h3>
        <dl className="workspace-facts">
          {!solo && (
            <div>
              <dt>회사 (먼저 서명)</dt>
              <dd>
                {signer || "확인 필요"}
                {title && ` · ${title}`}
              </dd>
            </div>
          )}
          <div>
            <dt>{solo ? "직원 (단독 서명)" : `${counterpart(outside)} (나중에 서명)`}</dt>
            <dd>
              {employee}
              {!outside && ` · ${system.소속}`}
            </dd>
          </div>
          {solo && (
            <div>
              <dt>회사 서명</dt>
              <dd>없음 (직원 단독 서명 서식)</dd>
            </div>
          )}
        </dl>
        <p className="hint">
          {outside ? "회사명은" : "회사명과 직원의 이름·소속은"} 초안을 만든 {snapshot.capturedOn}{" "}
          기준입니다. 서식을 고쳐도 이 계약의 본문은 바뀌지 않습니다.
        </p>
      </section>
      {changes && (
        <p className="alert warning">
          이 문서는 서식의 본문을 고쳤습니다. 고친 곳은 아래 문서에 표시됩니다
          {!solo && " (회사 서명자에게도 보입니다)"}.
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
          src={`/api/econtract/page?id=${data.id}`}
          marks={snapshot.upload.marks}
          signed={(current?.signatures ?? []).map((s) => ({
            party: s.party,
            name: s.name,
            signature: s.signature,
            on: formatAt(s.signedAt, shell.timezone).slice(0, 10),
          }))}
          viewer={`${shell.session.email} · ${data.at}`}
        />
      ) : (
        <ContractPaper
          changes={changes}
          title={template.name}
          content={content}
          kind={snapshot.kind}
          values={{ ...system, ...values }}
          marks={data.status === "draft"}
          numbered={!snapshot.legacy}
          viewer={`${shell.session.email} · ${data.at}`}
        />
      )}
      {snapshot.upload && (
        <p className="hint contract-hash">
          올린 원본의 해시(SHA-256): {snapshot.upload.fileHash}. 원본은 보관하지 않습니다. 앱은 올린
          계약서의 금액, 기간, 빠진 조항을 확인하지 않습니다.
        </p>
      )}

      {data.factor !== "ready" && (isEditable(data.status) || isWaiting(data.status)) && (
        <SecondFactorGate state={data.factor} purpose="계약을 고치거나 요청·취소하려면" />
      )}
      {data.factor === "ready" && isWaiting(data.status) && (
        <RecallAction id={data.id} revision={data.currentRevision} />
      )}
      {data.factor === "ready" && isEditable(data.status) && (
        <DraftActions
          base={base}
          id={data.id}
          revision={data.currentRevision}
          draft={data.status === "draft"}
          editable={signable}
          ready={data.status === "draft" && signable && missing.length === 0}
          employee={employee}
          signer={signer}
          today={data.today}
          dropped={changes?.dropped ?? []}
          external={outside}
          solo={solo}
        />
      )}
    </>
  );
}
