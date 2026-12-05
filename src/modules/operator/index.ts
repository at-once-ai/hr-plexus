// 운영사 백오피스 모듈의 공개 창구(PRD 4.3, 14.4-15). 다른 곳은 이 파일에서만 가져다 쓴다.

export { OperatorAuthError } from "./auth/secrets";
export { OperatorAuthentication } from "./auth/service";
export { OperatorActionError, OperatorError } from "./errors";
export {
  DEFAULT_TIMEZONE,
  listTenants,
  type OpenTenantInput,
  type OpenTenantResult,
  openTenant,
  prepareFirstAdminInvite,
  statusOf,
  type TenantStatus,
  type TenantSummary,
  tenantsNamed,
} from "./tenants";
