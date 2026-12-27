import { TemplatesView } from "../../econtract/pages/templates";
import { PRIVATE_META } from "../../econtract/view";

export const metadata = { title: "계약 서식 · 업무 계약 · HR 플랫폼", ...PRIVATE_META };

export default function Page() {
  return <TemplatesView area="business" />;
}
