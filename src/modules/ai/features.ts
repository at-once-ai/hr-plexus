// AI를 쓰는 기능은 모두 여기에 등록한다(PRD 14.13). 등록하지 않은 기능은 호출할 수 없다.
type Feature = {
  // 보낼 자료의 등급. customer_connection은 고객사 LLM에만 보낼 수 있고 자사 모델로 대신 보내지 않는다.
  // synthetic_only는 평가용 연결로 합성 자료만 보내는 기능이다. 창구가 연결 종류와 맞는지 확인한다.
  // 고객사·자사 연결은 아직 없으며, 추가할 때 이 값으로 연결을 골라야 한다.
  dataClass: "customer_connection" | "platform_allowed" | "synthetic_only";
  // 모델·지시문·상한이 바뀌면 올린다.
  version: string;
  maxInputBytes: number;
  maxOutputBytes: number;
  timeoutMs: number;
  maxTimeoutMs: number;
};
export const AI_FEATURES = {
  "helpdesk.conversation": {
    dataClass: "customer_connection",
    version: "helpdesk-conversation-mock-v1",
    maxInputBytes: 8000,
    maxOutputBytes: 3000,
    timeoutMs: 10_000,
    maxTimeoutMs: 30_000,
  },
  // 앱에서 쓰지 않는다. scripts/ai-evaluate.mts가 합성 문항으로만 부른다.
  "helpdesk.evaluation": {
    dataClass: "synthetic_only",
    version: "helpdesk-grounded-v1",
    maxInputBytes: 8000,
    maxOutputBytes: 6000,
    timeoutMs: 30_000,
    maxTimeoutMs: 30_000,
  },
} as const satisfies Record<string, Feature>;
export type AiFeature = keyof typeof AI_FEATURES;
