import type { Metadata } from "next";
import { cookies } from "next/headers";
import { getDb } from "@/db/client";
import { ContractError, ContractExternal, identityAvailable } from "@/modules/econtract";
import {
  DOWNLOAD_DAYS,
  externalChannel,
  NOTICE,
  partyName,
  statusName,
} from "@/modules/econtract/client";
import { SubscriptionError } from "@/modules/subscription";
import { ContractHeading } from "../../(app)/econtract/[id]/heading";
import { ContractPaper } from "../../(app)/econtract/paper";
import { SignForm } from "../../(app)/econtract/received/[id]/sign-form";
import { SignatureView } from "../../(app)/econtract/signature-view";
import { UploadPaper } from "../../(app)/econtract/upload-paper";
import { formatAt } from "../../(app)/shell";
import { SIGN_COOKIE } from "../cookie";
import { ExternalDocument, LeaveButton } from "./document";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "계약서 확인과 서명",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

async function load() {
  try {
    const session = (await cookies()).get(SIGN_COOKIE)?.value;
    return { data: await new ContractExternal(getDb()).view(session) };
  } catch (error) {
    if (error instanceof ContractError) return { error: error.message };
    if (error instanceof SubscriptionError)
      return { error: "지금은 이 계약을 열 수 없습니다. 계약을 보낸 회사에 문의하세요." };
    throw error;
  }
}

// 본인 확인을 마친 외부인이 보는 계약서. 직원 화면의 메뉴는 보이지 않는다.
export default async function ExternalContractPage() {
  const { data, error } = await load();
  if (!data)
    return (
      <main className="page sign-page">
        <h1>계약서 확인</h1>
        <p className="alert warning">{error}</p>
      </main>
    );
  const { snapshot, turn } = data;
  const { system, values, template, content, external } = snapshot;
  const usesKakao = Boolean(external && externalChannel(external) !== "email");
  const identity = identityAvailable();
  return (
    <main className="page sign-page">
      <div className="workspace-section-head">
        <ContractHeading
          title={turn ? `${template.name}에 서명해 주세요` : template.name}
          status={data.status}
        >
          <span className={`badge ${turn ? "warning" : "success"}`}>
            {turn ? "내 서명 필요" : statusName(data.status, true)}
          </span>{" "}
          <span className="muted">
            {system.회사명} · 회사 서명자 {values["회사 서명자 직함"]} {system["회사 서명자"]}
          </span>
        </ContractHeading>
        <LeaveButton />
      </div>
      <p className="alert warning">{NOTICE}</p>
      {data.status === "completed" && (
        <>
          <p className="alert success">
            <strong>두 사람이 모두 서명했습니다.</strong> 완료된 계약은 바꿀 수 없습니다. 서명본
            PDF를 메일로 보내며{usesKakao && ", 카카오톡으로도 완료 안내를 보냅니다"} (지금은
            시험용이라 실제로 보내지 않습니다). 안내가 오지 않거나 링크만 올 수 있고, 링크로{" "}
            {DOWNLOAD_DAYS}일 동안 다시 받을 수 있으니 지금 내려받아 보관하세요.
          </p>
          <ExternalDocument id={data.id} number={data.document?.number ?? null} />
        </>
      )}
      {turn && (
        <p>
          기한은 {data.dueOn} 밤 12시(24:00, 회사 시간)까지입니다. 아래 계약서를 끝까지 읽은 뒤
          서명하세요. 내용이 다르면 서명하지 말고 거절하거나 회사에 문의하세요.
        </p>
      )}
      {snapshot.upload ? (
        <UploadPaper
          title={template.name}
          pages={snapshot.upload.pages}
          src={`/api/sign/page?id=${data.id}`}
          marks={snapshot.upload.marks}
          signed={data.signatures.map((s) => ({
            party: s.party,
            name: s.name,
            signature: s.signature,
            on: formatAt(s.signedAt, data.timezone).slice(0, 10),
          }))}
          mine={turn ? "employee" : undefined}
          viewer={`${external?.email ?? data.name} · ${data.at}`}
        />
      ) : (
        <ContractPaper
          title={template.name}
          content={content}
          values={{ ...system, ...values }}
          marks={false}
          viewer={`${external?.email ?? data.name} · ${data.at}`}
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
                    {partyName(s.party, true)} · {s.name}
                  </strong>
                </p>
                <SignatureView signature={s.signature} name={s.name} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {turn && !data.signersOk && (
        <p className="alert danger">
          회사 서명자의 계정을 쓸 수 없어 지금은 서명할 수 없습니다. 계약을 보낸 회사에 알려 주세요.
        </p>
      )}
      {turn && (
        <SignForm
          key={data.revision}
          id={data.id}
          revision={data.revision}
          party="employee"
          name={data.name}
          recentFor={null}
          email={external?.email}
          kakao={usesKakao}
          signable={identity && data.signersOk}
          external
        />
      )}
    </main>
  );
}
