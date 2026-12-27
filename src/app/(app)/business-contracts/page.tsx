import type { ComponentProps } from "react";
import { ContractsView } from "../econtract/pages/list";
import { PRIVATE_META } from "../econtract/view";

export const metadata = { title: "업무 계약 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof ContractsView>, "area">) {
  return <ContractsView {...props} area="business" />;
}
