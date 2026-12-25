import type { RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import type { Source } from "@/modules/helpdesk/answer-policy";
import { planTurn } from "@/modules/helpdesk/conversation";
import { loadEvidence } from "@/modules/helpdesk/retrieval";
import { SINGLE } from "./single-question";

// 직원이 이 질문을 했을 때 답의 근거가 될 조항. 되묻거나 보류할 질문이면 비어 있다.
export async function searchEvidence(
  tx: Tx,
  question: string,
  keys: () => RecordKeys,
): Promise<Source[]> {
  const { sources, exceeded } = await loadEvidence(tx, keys);
  if (exceeded) throw new Error("검색 상한을 넘음");
  const plan = planTurn({ ...SINGLE, question }, sources);
  if (!Array.isArray(plan) || plan.length !== 1) throw new Error("용건이 하나가 아님");
  return plan[0].status === "answer" ? plan[0].sources : [];
}
