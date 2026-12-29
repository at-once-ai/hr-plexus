// 양식의 연결 역량 칸을 읽는다. 칸이 아예 없었으면 undefined를 돌려 기존 연결을 그대로 둔다.
export function readCompetencySlots(form: FormData) {
  const slots = Math.min(20, Math.max(0, Math.floor(Number(form.get("compSlots") ?? "0")) || 0));
  if (slots === 0) return undefined;
  const found: Array<{ competencyId: string; requiredLevel: number; required: boolean }> = [];
  for (let i = 1; i <= slots; i++) {
    const competencyId = String(form.get(`compId${i}`) ?? "").trim();
    if (!competencyId) continue;
    found.push({
      competencyId,
      requiredLevel: Number(form.get(`compLevel${i}`) ?? "3"),
      required: true,
    });
  }
  return found;
}
