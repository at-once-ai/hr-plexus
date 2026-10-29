// 인증·권한·감사로그 모듈의 공개 창구(PRD 14.4-10). 다른 모듈은 이 파일에서만 가져다 쓴다.
export {
  canSeeEmployee,
  hasPermission,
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
  createUser,
  getTenantSettings,
  listEmployeesForAccounts,
  listUsers,
  removeRole,
  setDirectoryPublic,
} from "./accounts";
export { type AuditEntry, listAuditLogs, recordAudit, recordView } from "./audit";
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
export { AccessDeniedError, AuthError } from "./errors";
export { passwordProblem } from "./password";
export {
  changePassword,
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
