import type { ComponentProps } from "react";
import { ContractView } from "../pages/detail";
import { PRIVATE_META } from "../view";

export const metadata = { title: "계약 보기 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof ContractView>, "area">) {
  return <ContractView {...props} area="hr" />;
}
