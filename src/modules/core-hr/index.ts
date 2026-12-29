// Core HR 모듈의 공개 창구. 다른 모듈은 이 파일에서만 가져다 쓴다(PRD 14.4-8 모듈 경계).

export {
  addConcurrent,
  addHire,
  addHires,
  addOrgClose,
  addOrgCreate,
  addOrgUpdate,
  addPersonnelAction,
  cancelChange,
  confirmChange,
  createChange,
  endConcurrent,
  findWarnings,
  type HireInput,
  type PersonnelAction,
  rejectChange,
} from "./changes";
export { type CodeKind, closeCode, createCode, listCodes } from "./codes";
export {
  correctEmpFact,
  correctEmployee,
  correctOrgCode,
  correctOrgFact,
  listCorrections,
} from "./corrections";
export { runDailyEvents } from "./daily";
export { addDays, todayIn } from "./dates";
export { CoreHrError } from "./errors";
export {
  addHistoryCode,
  addHistoryEmployees,
  addHistoryFacts,
  addHistoryOrgs,
  confirmHistory,
  dataStartDate,
  historyCorrectionCount,
  historyInfo,
  revertHistory,
  startHistory,
} from "./history";
export {
  CHANGE_KIND_LABELS,
  CHANGE_STATUS_LABELS,
  type ChangeLine,
  changeDetail,
  type EmployeeRow,
  employeeCorrections,
  employeeList,
  listChanges,
  loadOrgNames,
  pendingChangeCount,
  removeChangeEmployee,
  removeChangeOrg,
} from "./hr-views";
export {
  autoCodeOf,
  autoCodes,
  autoEmpNos,
  autoEmpNosByDate,
  CODE_PREFIX,
  existingEmpNos,
  existingOrgCodes,
  ORG_CODE_PATTERN,
  ORG_PREFIX,
  orgCodeProblem,
  ROOT_ORG_CODE,
} from "./org-codes";
export {
  flattenOrgDisplay,
  type OrgDisplayNode,
  orgChartOrder,
  orgDisplayAsOf,
  orgsClosedOn,
} from "./org-display";
export {
  type EmployeeView,
  employeeAsOf,
  employeeHistory,
  employeesAsOf,
  employeesByIds,
  findEmployeeByEmpNo,
  flattenOrgChart,
  hasCoreHrData,
  headcountAsOf,
  migrationInfo,
  type OrgNode,
  orgChartAsOf,
  orgPath,
} from "./queries";
export { createEmptyCompany, createSampleCompany, SAMPLE_PASSWORD } from "./sample";
export { BEGINNING, createTenant, getTenant, setupTenant, type Tx, withTenant } from "./tenant";
