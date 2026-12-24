// 브라우저에 형식만 노출한다. 암호화/키/서버 모듈의 런타임 가져오기는 없다.
export type { HelpdeskAnswerResult } from "./answer-engine";
export type { ConversationResult } from "./conversation-engine";
export type { RegulationReference } from "./fields";
export type { PackageFilter } from "./package-view";
export type { PolicyPackage } from "./policy-package";
export type { RegulationDraftInput } from "./regulations";

import type { HelpdeskCredits } from "./credits";
import type { Inquiries } from "./inquiries";
import type { PolicyPackageDrafts } from "./package-drafts";
import type { PolicyPackageViews } from "./package-view";
import type { Regulations } from "./regulations";
export type InquiryDetail = Awaited<ReturnType<Inquiries["read"]>>;
export type InquiryList = Awaited<ReturnType<Inquiries["list"]>>;
export type RegulationDetail = Awaited<ReturnType<Regulations["read"]>>;
export type RegulationList = Awaited<ReturnType<Regulations["list"]>>;
export type PackageList = Awaited<ReturnType<PolicyPackageViews["list"]>>;
export type PackageState = Awaited<ReturnType<PolicyPackageViews["state"]>>;
export type PackageBundle = Awaited<ReturnType<PolicyPackageViews["bundle"]>>;
export type PackageEdit = Awaited<ReturnType<PolicyPackageViews["edit"]>>;
export type PackageCases = Awaited<ReturnType<PolicyPackageViews["cases"]>>;
export type PackageCase = Awaited<ReturnType<PolicyPackageViews["readCase"]>>;
export type PackageCheck = Awaited<ReturnType<PolicyPackageViews["check"]>>;
export type PackageHistory = Awaited<ReturnType<PolicyPackageViews["history"]>>;
export type PackagePreview = Awaited<ReturnType<PolicyPackageDrafts["preview"]>>;
export type CreditBalance = Awaited<ReturnType<HelpdeskCredits["balance"]>>;
