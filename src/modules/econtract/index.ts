// 전자계약 공개 창구. 작성·요청은 HR, 서명은 당사자만 한다. 실제 외부 인증·메일은 없다.
export { contractAccess } from "./access";
export { type BatchRow, contractBatchViews } from "./batches";
export { type BulkOptions, ContractBulk } from "./bulk";
export { ContractConsents, contractConsents } from "./consents";
export { ContractDocuments, type DocumentInfo } from "./documents";
export { ContractDrafts, requireBusiness } from "./drafts";
export { contractExpiry } from "./expiry";
export { ContractExternal } from "./external";
export {
  contractKakaoMessage,
  type KakaoDeliveryResult,
  type KakaoMessage,
  type KakaoSender,
  sendKakao,
} from "./kakao";
export {
  type MailStatus,
  notifyBatchEmployees,
  notifyBatchSigner,
  notifyContract,
  testLink,
  testLinkAvailable,
} from "./mail";
export { type Client, ContractSigning, clientOf, identityAvailable } from "./signing";
export { contractEndDate } from "./snapshot";
export { ContractTemplates, type Template } from "./templates";
export { ContractError } from "./terms";
export { convertPdf } from "./upload-pages";
export { companyTime, contractViews } from "./views";
