// 계정 상태 표시(1-1 D4): 사용 중지 > 잠김 > 비밀번호 변경 필요 > 정상
export function accountStatus(
  u: { disabledAt: Date | null; lockedUntil: Date | null; mustChangePassword: boolean },
  now: Date,
) {
  if (u.disabledAt) return "사용 중지";
  if (u.lockedUntil && u.lockedUntil > now) return "잠김";
  if (u.mustChangePassword) return "비밀번호 변경 필요";
  return "정상";
}
