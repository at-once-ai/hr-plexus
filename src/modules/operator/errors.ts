// 운영사 처리(고객사 개통 등)에서 받아들일 수 없는 요청. 메시지는 그대로 운영사에게 보여 준다.
export class OperatorError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OperatorError";
  }
}
