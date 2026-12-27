import type { ComponentProps } from "react";
import { TemplateView } from "../../../econtract/pages/template";
import { PRIVATE_META } from "../../../econtract/view";

export const metadata = { title: "계약 서식 보기 · 업무 계약 · HR 플랫폼", ...PRIVATE_META };

export default function Page(props: Omit<ComponentProps<typeof TemplateView>, "area">) {
  return <TemplateView {...props} area="business" />;
}
