import { postJson } from "../(app)/client-task";

export const signApi = <T>(operation: string, input: object = {}) =>
  postJson<T>(
    `/api/sign/${operation}`,
    input,
    "처리 결과를 확인하지 못했습니다. 이미 처리됐을 수 있으니 화면을 새로고침해 확인하세요.",
  );
