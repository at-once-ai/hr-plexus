import { OperatorTenantList } from "./tenant-list";

export const dynamic = "force-dynamic";
export const metadata = { title: "고객사 · 운영사 콘솔" };

export default function OperatorPage() {
  return <OperatorTenantList />;
}
