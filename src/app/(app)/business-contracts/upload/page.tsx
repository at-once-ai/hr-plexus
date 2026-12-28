import { SecondFactor } from "@/modules/auth";
import { ContractDrafts, contractExpiry } from "@/modules/econtract";
import { SIGNER_TITLE } from "@/modules/econtract/client";
import { mayUse } from "../../econtract/area";
import { SecondFactorGate } from "../../econtract/second-factor";
import { UploadForm } from "../../econtract/upload-form";
import { contractView, PRIVATE_META } from "../../econtract/view";
import { loadShell } from "../../shell";

export const metadata = { title: "PDF 올려서 쓰기 · 업무 계약 · HR 플랫폼", ...PRIVATE_META };

export default async function UploadPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const shell = await loadShell();
  if (!mayUse(shell, "business")) return null;
  const { from } = await searchParams;
  const { data, error } = await contractView(shell.session, async (tx) => {
    const factor = await new SecondFactor().state(tx, shell.session);
    let renewal: {
      id: string;
      title: string;
      signerTitle: string;
      external: NonNullable<Awaited<ReturnType<ContractDrafts["get"]>>["snapshot"]["external"]>;
    } | null = null;
    let renewalWarning = "";
    if (from && factor === "ready") {
      try {
        const source = await new ContractDrafts().get(tx, from);
        const history = await contractExpiry.history(tx, from);
        const resolved = history.some((h) => h.action === "renewed" || h.action === "ended");
        if (
          source.status === "completed" &&
          source.expiresOn &&
          !resolved &&
          source.snapshot.upload &&
          source.snapshot.external
        ) {
          renewal = {
            id: source.id,
            title: source.snapshot.template.name,
            signerTitle: source.snapshot.values[SIGNER_TITLE] ?? "",
            external: source.snapshot.external,
          };
        } else {
          renewalWarning =
            "이미 만료 처리가 끝났거나 종료일이 없는 계약이어서 갱신으로 연결할 수 없습니다. 새 계약으로 올려 주세요.";
        }
      } catch {
        renewalWarning = "갱신할 원래 계약을 찾을 수 없어 새 계약으로 시작합니다.";
      }
    }
    return { factor, renewal, renewalWarning };
  });
  if (!data) return <p className="alert danger">{error}</p>;
  if (data.factor !== "ready")
    return <SecondFactorGate state={data.factor} purpose="PDF를 올리려면" />;
  return (
    <>
      {data.renewalWarning && <p className="alert warning">{data.renewalWarning}</p>}
      <UploadForm renewal={data.renewal ?? undefined} />
    </>
  );
}
