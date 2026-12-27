import type { ComponentProps } from "react";
import { EditContractView } from "../../../econtract/pages/edit";
import { PRIVATE_META } from "../../../econtract/view";

export const metadata = { title: "계약 고치기 · 업무 계약 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof EditContractView>, "area">) {
  return <EditContractView {...props} area="business" />;
}
