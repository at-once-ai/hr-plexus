// AI를 쓰는 기능은 모두 여기에 등록한다(PRD 14.13). 등록하지 않은 기능은 호출할 수 없다.
type Feature = {
  // 보낼 자료의 등급. customer_connection은 고객사 LLM에만 보낼 수 있고 자사 모델로 대신 보내지 않는다.
  // 지금은 mock뿐이라 표시만 한다. 실제 연결을 추가할 때 창구가 연결을 고르며 이 값을 강제해야 한다.
  dataClass: "customer_connection" | "platform_allowed";
  // 모델·지시문·상한이 바뀌면 올린다.
  version: string;
  maxInputBytes: number;
  maxOutputBytes: number;
  timeoutMs: number;
  maxTimeoutMs: number;
};
export const AI_FEATURES = {
  "helpdesk.answer": {
    dataClass: "customer_connection",
    version: "helpdesk-mock-v1",
    maxInputBytes: 8000,
    maxOutputBytes: 1000,
    timeoutMs: 10_000,
    maxTimeoutMs: 30_000,
  },
  "helpdesk.conversation": {
    dataClass: "customer_connection",
    version: "helpdesk-conversation-mock-v1",
    maxInputBytes: 8000,
    maxOutputBytes: 3000,
    timeoutMs: 10_000,
    maxTimeoutMs: 30_000,
  },
} as const satisfies Record<string, Feature>;
export type AiFeature = keyof typeof AI_FEATURES;
