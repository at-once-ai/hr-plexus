import type { Tx } from "@/db/client";

// 이벤트를 받는 모듈(PRD 14.4-11). 각 모듈은 처리 함수를 이름과 함께 등록한다.
// 0-6(구독 관리) 전에는 등록된 모든 모듈이 받는다.

export type EventMessage = {
  id: string;
  kind: string;
  phase: string;
  subjectType: string;
  subjectId: string;
  changeId: string | null;
  effectiveDate: string;
  payload: Record<string, unknown>;
};

// 처리 함수는 시스템 문맥 트랜잭션 안에서 실행된다. 같은 트랜잭션에서 전달 완료가 기록되므로,
// DB 안에서 하는 처리는 정확히 한 번 반영된다. 실패하면(예외) 처리 내용은 되돌리고 다시 시도한다.
export type EventHandler = (tx: Tx, event: EventMessage) => Promise<void>;

const handlers = new Map<string, EventHandler>();

export function registerSubscriber(name: string, handler: EventHandler) {
  handlers.set(name, handler);
}

export function unregisterSubscriber(name: string) {
  handlers.delete(name);
}

export function subscriberNames() {
  return [...handlers.keys()];
}

export function subscriber(name: string) {
  return handlers.get(name);
}
