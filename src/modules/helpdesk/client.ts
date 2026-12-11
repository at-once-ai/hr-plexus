// 브라우저에 형식만 노출한다. 암호화/키/서버 모듈의 런타임 가져오기는 없다.
export type { HelpdeskAnswerResult } from "./answer-engine";
export type { RegulationDraftInput } from "./regulations";

import type { HelpdeskCredits } from "./credits";
import type { Inquiries } from "./inquiries";
import type { Regulations } from "./regulations";
export type InquiryDetail = Awaited<ReturnType<Inquiries["read"]>>;
export type InquiryList = Awaited<ReturnType<Inquiries["list"]>>;
export type RegulationDetail = Awaited<ReturnType<Regulations["read"]>>;
export type RegulationList = Awaited<ReturnType<Regulations["list"]>>;
export type CreditBalance = Awaited<ReturnType<HelpdeskCredits["balance"]>>;
