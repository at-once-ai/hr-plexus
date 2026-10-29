// 인증·권한 오류. code로 화면 문구와 처리를 나눈다.
export class AuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

// 권한 밖 요청. withUser가 트랜잭션을 되돌린 뒤 감사 로그에 거부 기록을 남긴다(PRD 14.4-10).
export class AccessDeniedError extends AuthError {
  constructor(
    message: string,
    readonly attempt: { action: string; targetType?: string; targetId?: string; asOf?: string },
  ) {
    super("FORBIDDEN", message, attempt);
    this.name = "AccessDeniedError";
  }
}
