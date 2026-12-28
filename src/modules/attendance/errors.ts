export class AttendanceError extends Error {
  constructor(
    readonly code:
      | "SUBSCRIPTION_REQUIRED"
      | "FORBIDDEN"
      | "NOT_FOUND"
      | "INVALID_INPUT"
      | "CONFLICT"
      | "CHECK_RESTRICTED",
    message: string,
  ) {
    super(message);
    this.name = "AttendanceError";
  }
}
