// 전자계약 공개 창구. 작성·요청은 HR, 서명은 당사자만 한다. 실제 외부 인증·메일은 없다.
export { ContractDocuments, type DocumentInfo } from "./documents";
export { ContractDrafts } from "./drafts";
export { type MailStatus, notifyContract } from "./mail";
export { type Client, ContractSigning, clientOf, identityAvailable } from "./signing";
export { ContractTemplates, type Template } from "./templates";
export { ContractError } from "./terms";
export { companyTime, contractViews } from "./views";
