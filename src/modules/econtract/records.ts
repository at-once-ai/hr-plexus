import { createHash } from "node:crypto";
import type { ConsentChoice } from "./content";
import type { KakaoPhoneCheck } from "./external-party";
import type { Party, Signature } from "./signature";

// 서명 기록의 형식과 암호화 주소. 서명과 완료 문서가 함께 쓴다.
export type SignatureRecord = {
  format: 1;
  party: Party;
  name: string;
  signature: Signature;
  // 서명한 판의 내용 해시. 두 사람이 같은 내용에 서명했는지 확인한다.
  hash: string;
  // 신뢰 프록시를 정하기 전에는 요청 머리글의 주소라 참고용이다.
  ip: string | null;
  browser: string;
  // 외부인은 비밀번호 대신 메일 링크로 들어온다.
  checks: { password: boolean; phone: "mock"; secondFactor: boolean; link?: true };
  // 직원이 서명할 때 정한, 서명본을 받을 메일(D3). 없으면 로그인 메일로 보낸다.
  deliverTo?: string;
  // 직원이 서명할 때 정한, 완료 안내를 카카오톡으로 받을 휴대폰 번호(D6). 없으면 보내지 않는다.
  kakaoPhone?: string;
  // 서명 시점 인사기록카드(basic.phone) 대조 결과. 원문과 함께 암호화 서명 기록 안에만 보관한다.
  kakaoPhoneCheck?: KakaoPhoneCheck;
  // 동의서 서명 시 직원이 고른 동의·미동의(C4). 서약서·계약서에는 없다.
  consentChoice?: ConsentChoice;
  // 공통 본문과 변동 내용 표를 보고 한 번에 서명한 묶음(X16)
  batch?: string;
};
export const hashOf = (id: string, revision: number, snapshot: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(["econtract-content-v1", id.toLowerCase(), revision, snapshot]))
    .digest("hex");
export const signatureAddress = (tenant: string, id: string, party: Party, revision: number) => ({
  tenant,
  document: `signature:${party}:${id}`,
  revision,
});
export const closureAddress = (tenant: string, id: string, revision: number) => ({
  tenant,
  document: `closure:${id}`,
  revision,
});
