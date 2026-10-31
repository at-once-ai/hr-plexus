import type { Tx } from "@/db/client";

// 이벤트를 받는 모듈(PRD 14.4-11). 각 모듈은 처리 함수를 이름, 업무 모듈(구독 단위)과 함께 등록한다.
// 이벤트를 내보내는 시점에 고객사가 그 업무 모듈을 구독 중일 때만 받는다(PRD 14.4-14).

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

type Registered = { handler: EventHandler; module: string };

const handlers = new Map<string, Registered>();

// module: 구독 단위인 업무 모듈 이름(subscription 모듈의 MODULES, 예: "hris")
export function registerSubscriber(name: string, handler: EventHandler, opts: { module: string }) {
  handlers.set(name, { handler, module: opts.module });
}

export function unregisterSubscriber(name: string) {
  handlers.delete(name);
}

export function subscriberNames() {
  return [...handlers.keys()];
}

export function subscriber(name: string) {
  return handlers.get(name)?.handler;
}

// 받는 모듈 이름과 업무 모듈
export function subscriberModules() {
  return [...handlers.entries()].map(([name, r]) => ({ name, module: r.module }));
}
