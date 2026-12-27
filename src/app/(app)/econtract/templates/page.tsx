import { TemplatesView } from "../pages/templates";
import { PRIVATE_META } from "../view";

export const metadata = { title: "계약 서식 · HR 플랫폼", ...PRIVATE_META };

export default function Page() {
  return <TemplatesView area="hr" />;
}
