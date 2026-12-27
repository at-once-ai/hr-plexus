import type { ComponentProps } from "react";
import { EditContractView } from "../../pages/edit";
import { PRIVATE_META } from "../../view";

export const metadata = { title: "계약 고치기 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof EditContractView>, "area">) {
  return <EditContractView {...props} area="hr" />;
}
