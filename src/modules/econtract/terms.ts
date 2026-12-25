export class ContractError extends Error {
  constructor(
    readonly code: "INPUT" | "NOT_FOUND" | "CONFLICT" | "CRYPTO",
    message: string,
  ) {
    super(message);
    this.name = "ContractError";
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NOTICE =
  "개발·합성시험용 계약입니다. 실제 본인인증·메일 교부를 하지 않으며 법적 효력이 없습니다.";
export const REQUEST_DAYS = { min: 1, max: 30, default: 7 };
export function expectedRevision(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647)
    throw new ContractError("INPUT", "문서 판을 확인하세요.");
}
export function nextRevision(value: number) {
  expectedRevision(value);
  if (value === 2_147_483_647)
    throw new ContractError(
      "CONFLICT",
      "추가할 수 있는 판의 한도에 도달했습니다. 취소하고 새로 작성하세요.",
    );
  return value + 1;
}
