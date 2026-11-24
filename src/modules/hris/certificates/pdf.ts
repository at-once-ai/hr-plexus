import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb } from "pdf-lib";
import {
  CERTIFICATE_KINDS,
  CertificateError,
  type CertificateSnapshot,
  MAX_PDF_BYTES,
} from "./fields";

let fontBytes: Promise<Buffer> | undefined;
export async function certificatePdf(
  snapshot: CertificateSnapshot,
  stamp: Uint8Array,
  number: string,
  token: string,
  preview = false,
) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  fontBytes ??= readFile(join(process.cwd(), "assets/fonts/NanumGothic-Regular.ttf"));
  // 나눔고딕 복합 글리프는 부분 포함 시 일부 PDF 렌더러에서 빠져 전체 글꼴을 포함한다.
  const font = await doc.embedFont(await fontBytes, { subset: false });
  const page = doc.addPage([595.28, 841.89]);
  const characters = new Set(font.getCharacterSet());
  const text = (value: string, x: number, y: number, size = 12) => {
    if (Array.from(value).some((c) => !characters.has(c.codePointAt(0) ?? 0)))
      throw new CertificateError(
        "FONT",
        "글꼴이 지원하지 않는 문자가 있습니다. 원본/입력을 확인하세요.",
      );
    page.drawText(value, { x, y, size, font, color: rgb(0.08, 0.08, 0.08) });
  };
  const lines = (value: string, width: number, size = 12) => {
    const result: string[] = [];
    let line = "";
    for (const char of value) {
      if (font.widthOfTextAtSize(line + char, size) > width && line) {
        result.push(line);
        line = "";
      }
      line += char;
    }
    if (line) result.push(line);
    return result;
  };
  text(preview ? "미리보기 · 정식 증명서 아님" : `발급번호: ${number}`, 50, 790, 10);
  text(CERTIFICATE_KINDS[snapshot.kind], 190, 731, 26);
  let y = 670;
  const row = (label: string, value: string) => {
    const wrapped = lines(value, 345);
    if (y - wrapped.length * 19 < 340)
      throw new CertificateError(
        "PDF_LAYOUT",
        "출력 항목이 너무 깁니다. 선택 항목을 줄여 다시 확인하세요.",
      );
    text(label, 54, y);
    for (const line of wrapped) {
      text(line, 168, y);
      y -= 19;
    }
    y -= 13;
  };
  row("성명", snapshot.name);
  row(
    "근무기간",
    `${snapshot.from} ~ ${snapshot.employed ? `${snapshot.to} (현재 재직 중)` : snapshot.to}`,
  );
  if (snapshot.org) row("소속", snapshot.org);
  if (snapshot.position) row("직위", snapshot.position);
  if (snapshot.job) row("직무", snapshot.job);
  if (snapshot.purpose) row("용도", snapshot.purpose);
  if (snapshot.recipient) row("제출처", snapshot.recipient);
  row("발급기관", snapshot.issuer.name);
  if (snapshot.issuer.address) row("기관 주소", snapshot.issuer.address);
  text("위와 같이 증명합니다.", 230, 300, 13);
  text(`발급일: ${snapshot.issuedOn}`, 223, 264);
  const repLines = lines(`대표자 ${snapshot.issuer.representative}`, 350);
  let repY = 225;
  for (const line of repLines) {
    text(line, 100, repY);
    repY -= 18;
  }
  const image = await doc.embedPng(stamp);
  const size = image.scaleToFit(70, 70);
  page.drawImage(image, { x: 444, y: 188, width: size.width, height: size.height });
  text(
    preview ? "미리보기에서는 진위 확인 번호를 발급하지 않습니다." : `진위 확인 번호: ${token}`,
    50,
    132,
    10,
  );
  text("진위 확인 화면에서 번호 상태와 원본 PDF 파일 일치를 확인하세요.", 50, 108, 10);
  text("번호 상태만으로 문서 내용의 무변조 또는 법적 효력을 보증하지 않습니다.", 50, 89, 9);
  // 이름·사번·용도·제출처를 PDF 메타데이터에 복제하지 않는다.
  doc.setTitle(CERTIFICATE_KINDS[snapshot.kind]);
  doc.setAuthor("");
  doc.setCreator("HR 증명서 발급");
  const result = Buffer.from(await doc.save());
  if (result.length > MAX_PDF_BYTES)
    throw new CertificateError("PDF_SIZE", "문서 크기가 발급 한도를 넘었습니다.");
  return result;
}
