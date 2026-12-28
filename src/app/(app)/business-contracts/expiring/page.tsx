import { ExpiringContractsView } from "../../econtract/pages/expiring";
import { PRIVATE_META } from "../../econtract/view";

export const metadata = { title: "곧 끝나는 계약 · 업무 계약 · HR 플랫폼", ...PRIVATE_META };

export default function BusinessExpiringPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  return <ExpiringContractsView area="business" searchParams={searchParams} />;
}
