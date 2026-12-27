import { SecondFactor } from "@/modules/auth";
import { mayUse } from "../../econtract/area";
import { SecondFactorGate } from "../../econtract/second-factor";
import { UploadForm } from "../../econtract/upload-form";
import { contractView, PRIVATE_META } from "../../econtract/view";
import { loadShell } from "../../shell";

export const metadata = { title: "PDF 올려서 쓰기 · 업무 계약 · HR 플랫폼", ...PRIVATE_META };

export default async function UploadPage() {
  const shell = await loadShell();
  if (!mayUse(shell, "business")) return null;
  const { data, error } = await contractView(shell.session, (tx) =>
    new SecondFactor().state(tx, shell.session),
  );
  if (!data) return <p className="alert danger">{error}</p>;
  if (data !== "ready") return <SecondFactorGate state={data} purpose="PDF를 올리려면" />;
  return <UploadForm />;
}
