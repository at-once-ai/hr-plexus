import type { ComponentProps } from "react";
import { NewContractView } from "../pages/new";
import { PRIVATE_META } from "../view";

export const metadata = { title: "새 계약 쓰기 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof NewContractView>, "area">) {
  return <NewContractView {...props} area="hr" />;
}
