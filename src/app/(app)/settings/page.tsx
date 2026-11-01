import { redirect } from "next/navigation";

// 설정 첫 화면은 계정·역할
export default function SettingsPage() {
  redirect("/settings/accounts");
}
