// 구독·AI 크레딧 기록 모듈의 공개 창구(PRD 14.4-14). 다른 모듈은 이 파일에서만 가져다 쓴다.
export {
  CREDITS_MAX,
  correctCreditUsage,
  creditMonthlyTotals,
  FEATURE_MAX,
  listCreditUsages,
  recordCreditUsage,
} from "./credits";
export { NOT_SUBSCRIBED, SubscriptionError } from "./errors";
export {
  ALWAYS_INCLUDED,
  findModule,
  isModuleCode,
  MODULES,
  type ModuleCode,
  moduleLabel,
} from "./modules";
export {
  cancelReservation,
  changeEndDate,
  isSubscribed,
  listPeriods,
  openPeriods,
  type Period,
  requireSubscribed,
  type StartInput,
  startSubscription,
  subscribedModules,
  subscriptionStatus,
} from "./subscriptions";
