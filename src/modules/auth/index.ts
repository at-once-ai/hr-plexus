// 인증·권한·감사로그 모듈의 공개 창구(PRD 14.4-10). 다른 모듈은 이 파일에서만 가져다 쓴다.
export {
  canSeeEmployee,
  hasPermission,
  myEmployeeId,
  myRoles,
  type Permission,
  type RoleName,
  requireEmployeeInScope,
  requireOrgInScope,
  requirePermission,
  scopeOrgIds,
} from "./access";
export {
  assignRole,
  createInvitedUser,
  createUser,
  disableUser,
  enableUser,
  getTenantSettings,
  listEmployeesForAccounts,
  listUsers,
  removeRole,
  resetPassword,
  setDirectoryPublic,
  unlockUser,
} from "./accounts";
export {
  AUDIT_PAGE_SIZE,
  type AuditEntry,
  type AuditSearch,
  listAuditLogs,
  recordAudit,
  recordAudits,
  recordView,
  searchAuditLogs,
} from "./audit";
export { AUDIT_GROUPS, type AuditGroupKey, auditLabel, auditTargetLabel } from "./audit-labels";
export {
  type Actor,
  asSystem,
  type ContextOptions,
  currentActor,
  setAsOf,
  todayOf,
  withContext,
  withUser,
} from "./context";
export type { EmailTokenPurpose } from "./email-tokens";
export {
  consumeEmailToken,
  issueEmailToken,
  prepareAccountEmail,
  safeEmailTokenPurpose,
} from "./email-tokens";
export { AccessDeniedError, AuthError } from "./errors";
export { validateLiveSession, withLiveSession } from "./live-session";
export { dispatchAccountLink, requestPasswordReset, sendAccountLink } from "./mail";
export { hashToken, newSessionToken, passwordProblem } from "./password";
export { resetSecondFactor, SecondFactor, type SecondFactorState } from "./second-factor";
export {
  changePassword,
  confirmPassword,
  getSession,
  IDLE_MINUTES,
  LOCK_MINUTES,
  login,
  logout,
  MAX_FAILED_ATTEMPTS,
  MAX_SESSION_HOURS,
  type Session,
  withSession,
} from "./sessions";
export {
  applyTrustedBrowser,
  forgetBrowsers,
  rememberBrowser,
  TRUST_DAYS,
} from "./trusted-browsers";
