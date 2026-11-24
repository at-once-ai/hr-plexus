export class CertificateError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CertificateError";
  }
}
export const CERTIFICATE_KINDS = { employment: "재직 증명서", career: "경력 증명서" } as const;
export type CertificateKind = keyof typeof CERTIFICATE_KINDS;
export const PRINT_FIELDS = {
  org: "소속",
  position: "직위",
  job: "직무",
  address: "발급기관 주소",
} as const;
export type PrintField = keyof typeof PRINT_FIELDS;
export type CertificateInput = {
  kind: CertificateKind;
  fields: PrintField[];
  purpose: string;
  recipient: string;
};
export type IssuerProfile = {
  name: string;
  representative: string;
  address: string;
  stamp: string;
  enabled: boolean;
  reason: string;
};
export type CertificateSnapshot = {
  kind: CertificateKind;
  name: string;
  from: string;
  to: string;
  employed: boolean;
  issuer: { name: string; representative: string; address?: string };
  org?: string;
  position?: string;
  job?: string;
  purpose?: string;
  recipient?: string;
  issuedOn: string;
};
export const MAX_PDF_BYTES = 5 * 1024 * 1024;
export const STAMP_BYTES = 256 * 1024;
export function certText(value: unknown, max: number, required = false) {
  if (typeof value !== "string" || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value))
    throw new CertificateError("INPUT", "입력 내용과 글자 수를 확인하세요.");
  const text = value.trim();
  if (required && !text) throw new CertificateError("INPUT", "필수 항목을 입력하세요.");
  return text;
}
export function certificateInput(value: unknown): CertificateInput {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new CertificateError("INPUT", "발급 항목을 확인하세요.");
  const raw = value as Record<string, unknown>;
  if (
    Object.keys(raw).some((key) => !["kind", "fields", "purpose", "recipient"].includes(key)) ||
    typeof raw.kind !== "string" ||
    !Object.hasOwn(CERTIFICATE_KINDS, raw.kind) ||
    !Array.isArray(raw.fields) ||
    raw.fields.length > 4 ||
    raw.fields.some((f) => typeof f !== "string" || !Object.hasOwn(PRINT_FIELDS, f)) ||
    new Set(raw.fields).size !== raw.fields.length
  )
    throw new CertificateError("INPUT", "발급 항목을 확인하세요.");
  return {
    kind: raw.kind as CertificateKind,
    fields: (raw.fields as PrintField[]).toSorted(),
    purpose: certText(raw.purpose ?? "", 100),
    recipient: certText(raw.recipient ?? "", 100),
  };
}
