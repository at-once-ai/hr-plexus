// 업무 규칙 위반. message는 HR 담당자에게 그대로 보여줄 수 있는 문장으로 쓴다.
export class CoreHrError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "CoreHrError";
  }
}
