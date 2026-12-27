import type { ComponentProps } from "react";
import { TemplateView } from "../../pages/template";
import { PRIVATE_META } from "../../view";

export const metadata = { title: "계약 서식 보기 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof TemplateView>, "area">) {
  return <TemplateView {...props} area="hr" />;
}
