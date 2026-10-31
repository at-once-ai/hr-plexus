// 데이터 이관 모듈의 공개 창구(PRD 14.4-12). 다른 모듈과 화면은 이 파일에서만 가져다 쓴다.

export {
  applyHistoryMigration,
  CONSENT_TEXT,
  CONSENT_VERSION,
  type HistoryInput,
  type HistoryResult,
  historyStatus,
  historyTemplate,
  revertHistoryMigration,
  validateHistoryMigration,
} from "./history";
export type { HistorySummary } from "./history-validate";
export {
  applyMigration,
  errorFile,
  type MigrationInput,
  type MigrationResult,
  migrationStatus,
  migrationTemplate,
  validateMigration,
} from "./migrate";
export { type MigrationResultView, migrationResult, type ResultOrg } from "./result";
export { HISTORY_SHEET, MAX_EMPLOYEES, MAX_FILE_BYTES, SHEET } from "./sheets";
export type { Summary } from "./validate";
export type { Issue } from "./workbook";
