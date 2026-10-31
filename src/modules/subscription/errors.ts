// 구독·크레딧 처리에서 받아들일 수 없는 요청. 메시지는 그대로 사용자(운영사)에게 보여 준다.
export class SubscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubscriptionError";
  }
}

export const NOT_SUBSCRIBED = "구독하지 않은 모듈입니다.";
