import { ExpiringContractsView } from "../pages/expiring";
import { PRIVATE_META } from "../view";

export const metadata = { title: "곧 끝나는 계약 · 전자계약 · HR 플랫폼", ...PRIVATE_META };

export default function EcontractExpiringPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  return <ExpiringContractsView area="hr" searchParams={searchParams} />;
}
