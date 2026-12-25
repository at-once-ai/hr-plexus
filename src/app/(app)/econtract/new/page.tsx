import { loadShell } from "../../shell";
import { ContractEditor } from "../editor";
import { PRIVATE_META } from "../view";

export const metadata = { title: "새 계약 쓰기 · HR 플랫폼", ...PRIVATE_META };

export default async function NewContractPage() {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  return <ContractEditor />;
}
