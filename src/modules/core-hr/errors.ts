import { tooLong, tooLongMessage } from "@/lib/input";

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

// 입력 길이 확인(PRD 14.4-13). 넘으면 처리하지 않는다.
export function checkLengths(
  fields: [label: string, value: string | null | undefined, max: number][],
) {
  for (const [label, value, max] of fields) {
    if (tooLong(value, max)) throw new CoreHrError("INPUT_TOO_LONG", tooLongMessage(label, max));
  }
}
