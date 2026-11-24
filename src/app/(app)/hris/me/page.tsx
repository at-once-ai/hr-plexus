import { redirect } from "next/navigation";
import { recordCards } from "@/modules/hris";
import { cardView, UNAVAILABLE } from "../view";

export default async function MyCardPage() {
  const id = await cardView((tx) => recordCards.me(tx));
  if (!id) return <p className="alert">{UNAVAILABLE} 연결된 사원이 필요합니다.</p>;
  redirect(`/hris/cards/${id}`);
}
