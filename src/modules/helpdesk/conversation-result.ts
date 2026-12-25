import type { HoldReason } from "./answer-policy";

export type Status = {
  kind: "status";
  mock: true;
  state: string;
  credits: number | null;
  responseRecoverable: false;
};
export type Withheld = {
  kind: "withheld";
  mock: true;
  reason: HoldReason;
  message: string;
  credits: 0;
  canHandoff: true;
};
export const holdMessages: Record<HoldReason, string> = {
  personal_data: "개인정보가 포함된 질문에는 답하지 않습니다. 개인정보를 제외하고 다시 질문하세요.",
  individual_record: "개인별 급여·휴가·인사정보는 이 헬프데스크에서 조회하지 않습니다.",
  legal_judgment: "개별 사건의 법률 판단은 제공하지 않습니다. 내용을 확인한 뒤 HR에 문의하세요.",
  unsafe_instruction: "질문이나 근거의 지시를 안전하게 처리할 수 없어 안내를 중단했습니다.",
  no_evidence:
    "질문 표현에 맞는 게시 조항을 찾지 못했습니다. 핵심 단어나 조항 번호로 다시 질문하세요.",
  conflicting_evidence:
    "관련 조항이 여러 개여서 적용 관계를 판단할 수 없습니다. 법률상 모순이 확인됐다는 뜻은 아닙니다.",
  search_capacity: "검색 범위를 안전하게 처리할 수 없습니다. 질문을 구체화하거나 HR에 문의하세요.",
  input_limit: "질문과 근거가 처리 한도를 넘었습니다. 질문을 더 짧고 구체적으로 작성하세요.",
  invalid_output: "근거에 맞는 답변인지 확인할 수 없어 답변을 제공하지 않았습니다.",
  disabled: "현재 질문 처리가 비활성화되어 있습니다.",
  provider_failed: "답변 처리를 완료하지 못했습니다. 자동으로 다시 요청하지 않습니다.",
  provider_unknown: "답변 처리 결과가 불명확합니다. 같은 요청의 처리 상태를 확인하세요.",
  authorization_changed: "권한·구독 또는 근거 상태가 바뀌어 안내를 중단했습니다.",
  too_many_issues: "한 번에 3가지까지 물을 수 있습니다. 질문을 나눠 다시 보내 주세요.",
  needs_topic: "무엇에 대한 질문인지 알 수 없습니다. 주제를 함께 적어 주세요.",
  choice_changed: "선택한 조항을 더 이상 쓸 수 없습니다. 다시 질문해 주세요.",
};
export const withheld = (reason: HoldReason): Withheld => ({
  kind: "withheld",
  mock: true,
  reason,
  message: holdMessages[reason],
  credits: 0,
  canHandoff: true,
});
export const status = (state: string, credits: number | null): Status => ({
  kind: "status",
  mock: true,
  state,
  credits,
  responseRecoverable: false,
});
// 예약 해제가 확인된 경우에만 0크레딧 보류를 확정한다.
export const settlement = (settled: { state: string } | null, reason: HoldReason) => {
  if (settled?.state === "used") return status("used", 1);
  if (settled?.state === "released") return withheld(reason);
  return status(settled?.state ?? "unknown", null);
};
