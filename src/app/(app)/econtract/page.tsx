import type { ComponentProps } from "react";
import { ContractsView } from "./pages/list";
import { PRIVATE_META } from "./view";

export const metadata = { title: "전자계약 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof ContractsView>, "area">) {
  return <ContractsView {...props} area="hr" />;
}
