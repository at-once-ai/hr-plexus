import { emailDeliveryConfig, kakaoDeliveryMode } from "@/config/env";
import { externalLinkPath } from "@/modules/email/templates";

// 전자계약 카카오톡 알림톡과 대체 문자(D5~D8).
// 메시지에는 회사명과 계약 이름만 넣고 금액·계약 본문은 넣지 않는다.
export type KakaoMessage = {
  to: string;
  company: string;
  contractName: string;
  kind: "turn" | "completed";
  buttonLabel: string;
  buttonUrl: string;
  text: string;
  fallbackSmsText: string;
};

export type KakaoDeliveryResult = {
  status: "mocked" | "sent" | "failed";
  fallbackSms: boolean;
};

export type KakaoSender = (message: KakaoMessage) => Promise<KakaoDeliveryResult>;

const clean = (value: string, fallback: string) =>
  value
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 120) || fallback;

export function contractKakaoMessage(
  to: string,
  input: {
    id: string;
    kind: "turn" | "completed";
    company: string;
    contractName: string;
    link?: string;
    solo?: boolean;
  },
): KakaoMessage {
  // 실제 발송은 발송 업체 가입과 카카오 심사 뒤 별도 승인으로 연다(D8).
  if (kakaoDeliveryMode() !== "mock") throw new Error("CONTRACT_KAKAO_NOT_ALLOWED");
  const { appOrigin } = emailDeliveryConfig();
  const buttonUrl = new URL(
    input.link
      ? externalLinkPath(input.link)
      : `/econtract/received/${encodeURIComponent(input.id)}`,
    appOrigin,
  ).href;
  const company = clean(input.company, "회사");
  const contractName = clean(input.contractName, "계약서");
  const done = input.kind === "completed";
  const buttonLabel = done
    ? input.solo
      ? "완료된 문서 보기"
      : "완료된 계약서 보기"
    : "계약서 확인";
  const body = input.link
    ? done
      ? "두 사람이 모두 서명했습니다. 아래 버튼에서 본인 확인 뒤 계약서를 보고 PDF를 내려받을 수 있습니다."
      : "서명할 차례입니다. 아래 버튼에서 본인 확인 뒤 계약서를 확인하고 서명하세요. 이 링크를 다른 사람에게 전달하지 마세요."
    : input.solo
      ? "서명이 완료됐습니다. 아래 버튼에서 로그인해 완료된 문서를 보고 PDF를 내려받을 수 있습니다."
      : "두 사람이 모두 서명했습니다. 아래 버튼에서 로그인해 완료된 계약서를 보고 PDF를 내려받을 수 있습니다.";
  const note =
    "시험용 안내이며 법적 효력이 없습니다. 요청한 기억이 없으면 계약을 보낸 회사에 확인하세요.";
  const text = `[${company}] ${contractName} ${done ? "계약 완료" : "서명 요청"} (시험용)\n\n${body}\n\n${note}`;
  // 카카오톡이 없거나 막았을 때 문자로 대신 보낸다(D7). 회사명·계약 이름·링크만 넣는다.
  const smsGuide = input.link
    ? done
      ? "본인 확인 뒤 완료된 계약서를 확인하세요."
      : "본인 확인 뒤 계약서를 확인하고 서명하세요."
    : "로그인 뒤 완료된 계약서를 확인하세요.";
  const fallbackSmsText = `[${company}] ${contractName} ${done ? "계약 완료" : "서명 요청"} (시험용)\n${buttonUrl}\n${smsGuide}`;
  return {
    to,
    company,
    contractName,
    kind: input.kind,
    buttonLabel,
    buttonUrl,
    text,
    fallbackSmsText,
  };
}

export const sendKakao: KakaoSender = async () => {
  const mode = kakaoDeliveryMode();
  if (mode === "disabled") throw new Error("KAKAO_DELIVERY_DISABLED");
  // 시험용 모드에서는 번호·링크·메시지 내용을 로그나 DB에 남기지 않는다.
  return { status: "mocked", fallbackSms: false };
};
