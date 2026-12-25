import { postJson } from "../client-task";

export {
  ApiFailure,
  useHeadingFocus,
  useInitialTask,
  useLeaveWarning,
  useTask,
} from "../client-task";
export const api = <T,>(operation: string, input: object = {}) =>
  postJson<T>(
    `/api/helpdesk/${operation}`,
    input,
    "요청 결과를 확인하지 못했습니다. 자동 재요청하지 않습니다. 같은 요청의 처리 상태를 확인하세요.",
  );

const states: Record<string, string> = {
  open: "접수",
  resolved: "처리완료",
  expired: "원문 만료",
  reserved: "예약됨",
  calling: "처리 중",
  unknown: "처리 불명",
  used: "사용 확정",
  released: "예약 해제",
  not_received: "접수 기록 없음",
  already_started: "이미 처리 시작",
};
export const statusName = (value: string) => states[value] ?? "상태 확인 필요";
