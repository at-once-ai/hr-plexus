import { parseSafeSupportEmail, parseSafeSupportUrl, supportConfig } from "@/config/env";

// 1-9 고객센터 연결(S2): 외부 고객지원 포털 주소·이메일 연결 상태.
// 잘못된 환경변수(http:/javascript:/자격정보 포함 URL 등)는 안전하게 차단해 링크를 렌더링하지 않는다.
export type SupportChannel = {
  portalUrl: string | null;
  email: string | null;
  misconfigured: boolean;
};

export function readSupportChannel(source?: Record<string, string | undefined>): SupportChannel {
  try {
    const cfg = supportConfig(source);
    return {
      portalUrl: parseSafeSupportUrl(cfg.portalUrl),
      email: parseSafeSupportEmail(cfg.email),
      misconfigured: false,
    };
  } catch {
    return {
      portalUrl: null,
      email: null,
      misconfigured: true,
    };
  }
}

export { parseSafeSupportEmail, parseSafeSupportUrl };
