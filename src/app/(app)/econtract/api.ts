import { postJson } from "../client-task";

export const contractApi = <T>(operation: string, input: object) =>
  postJson<T>(
    `/api/econtract/${operation}`,
    input,
    "처리 결과를 확인하지 못했습니다. 이미 처리됐을 수 있으니 계약 목록에서 확인한 뒤 다시 시도하세요.",
  );
