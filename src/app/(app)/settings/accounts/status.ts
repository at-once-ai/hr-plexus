// 계정 상태 표시(1-1 D4): 사용 중지 > 잠김 > 비밀번호 변경 필요 > 정상. tone은 배지 색(글자로도 뜻을 전함)
export type Tone = "success" | "warning" | "danger" | "info";

export function accountStatus(
  u: { disabledAt: Date | null; lockedUntil: Date | null; mustChangePassword: boolean },
  now: Date,
): { label: string; tone: Tone } {
  if (u.disabledAt) return { label: "사용 중지", tone: "danger" };
  if (u.lockedUntil && u.lockedUntil > now) return { label: "잠김", tone: "warning" };
  if (u.mustChangePassword) return { label: "초대 대기·변경 필요", tone: "info" };
  return { label: "정상", tone: "success" };
}
