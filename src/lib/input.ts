// 입력 길이 상한(PRD 14.4-13). 모든 외부 입력은 서버에서 이 상한으로 확인한다.
export const LIMITS = {
  email: 254,
  // bcrypt는 앞 72바이트만 쓴다(영문·숫자 72자, 한글 24자)
  passwordBytes: 72,
  name: 100,
  // 사번, 코드, 조직 번호
  code: 50,
  // 사유 등 긴 글
  text: 2000,
} as const;

export const tooLong = (value: string | null | undefined, max: number) =>
  typeof value === "string" && value.length > max;

export const tooLongMessage = (label: string, max: number) =>
  `${label}은(는) ${max.toLocaleString()}자까지 입력할 수 있습니다.`;
