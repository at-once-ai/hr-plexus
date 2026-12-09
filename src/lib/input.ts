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

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-"))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isOffsetDateTime(value: string) {
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-](\d{2}):(\d{2}))$/.exec(
    value,
  );
  return (
    !!parts &&
    isCalendarDate(parts[1]) &&
    Number(parts[2]) < 24 &&
    Number(parts[3]) < 60 &&
    Number(parts[4] ?? 0) < 60 &&
    Number(parts[6] ?? 0) < 24 &&
    Number(parts[7] ?? 0) < 60 &&
    Number.isFinite(Date.parse(value))
  );
}

export function hasOption<T extends object>(options: T, value: unknown): value is keyof T {
  return typeof value === "string" && Object.hasOwn(options, value);
}
