import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  beginText,
  endText,
  PDFDict,
  PDFDocument,
  type PDFFont,
  PDFHexString,
  PDFName,
  type PDFPage,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingGrayscaleColor,
  setFontAndSize,
  setTextMatrix,
  showText,
} from "pdf-lib";
import { partyName } from "./client";
import { CONSENT_CHOICE_NAMES, type ConsentChoice, renderClauses } from "./content";
import { PAD, type Party, type Signature, strokePath } from "./signature";
import type { Snapshot } from "./snapshot";
import { ContractError } from "./terms";
import { type MarkKind, UNIT } from "./upload";

export type SignedParty = {
  party: Party;
  name: string;
  title?: string;
  signature: Signature;
  at: string;
  browser: string;
  ip: string | null;
  secondFactor: boolean;
  // 회사 계정 없이 메일 링크로 서명한 외부인인지
  link?: true;
  // 공통 본문과 변동 내용 표를 보고 여러 계약에 한 번에 서명했는지
  batch?: boolean;
  // 동의서 서명 시 직원이 고른 동의·미동의(C4)
  consentChoice?: ConsentChoice;
};
const TEST_MARK = "시험용 · 법적 효력 없음";
const SIZE: [number, number] = [595.28, 841.89];
const LEFT = 54;
const WIDTH = SIZE[0] - LEFT * 2;
const TOP = 770;
// 아래쪽은 문서번호와 내려받은 사람 표시 자리다.
const BOTTOM = 70;
const INK = rgb(0.08, 0.08, 0.08);
const SOFT = rgb(0.38, 0.38, 0.38);

type Glyphs = {
  characterSet: number[];
  layout: (text: string) => { glyphs: { id: number }[] };
};
let loaded: Promise<{ bytes: Buffer; glyphs: Glyphs; characters: Set<number> }> | undefined;
function loadFont() {
  loaded ??= readFile(join(process.cwd(), "assets/fonts/NanumGothic-Regular.ttf")).then((bytes) => {
    const glyphs = (fontkit as unknown as { create: (b: Uint8Array) => Glyphs }).create(bytes);
    return { bytes, glyphs, characters: new Set(glyphs.characterSet) };
  });
  return loaded;
}
// 글꼴에 없는 공백은 보통 공백으로, 폭이 없는 글자는 빼고 그린다. 보이는 문구는 그대로다.
const lineBreaks = (text: string) =>
  text
    .replaceAll("\r\n", "\n")
    .replaceAll("\t", "  ")
    .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    .replace(/\u200b|\u200c|\u200d|\u2060|\ufeff/g, "")
    .split("\n");
// 글꼴에 없는 ①~⑳은 원과 숫자를 그려 같은 모양으로 넣는다. 서명한 문구를 다른 글자로 바꾸지 않는다.
const CIRCLED = /[①-⑳]/;
const printable = (char: string, characters: Set<number>) =>
  CIRCLED.test(char) || characters.has(char.codePointAt(0) ?? 0);
const paragraphs = (snapshot: Snapshot) =>
  renderClauses(snapshot.content, { ...snapshot.system, ...snapshot.values }, snapshot.kind).map(
    (clause, i) => ({
      title: snapshot.legacy ? clause.title : `제${i + 1}조 (${clause.title})`,
      text: clause.parts.map((part) => ("text" in part ? part.text : part.value)).join(""),
    }),
  );

// 요청할 때 미리 확인한다. 마지막 서명에서야 PDF를 못 만드는 일을 막는다.
export async function requirePrintable(snapshot: Snapshot) {
  const { characters } = await loadFont();
  const all = [
    snapshot.template.name,
    ...Object.values(snapshot.system),
    ...Object.values(snapshot.values),
    ...paragraphs(snapshot).flatMap((p) => [p.title, p.text]),
  ];
  const bad = new Set(
    all.flatMap((text) =>
      Array.from(lineBreaks(text).join("")).filter((c) => !printable(c, characters)),
    ),
  );
  if (bad.size)
    throw new ContractError(
      "INPUT",
      `완료 문서에 넣을 수 없는 글자가 있습니다. 지우거나 바꾸세요: ${[...bad]
        .slice(0, 10)
        .map(
          (c) => `${c}(U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")})`,
        )
        .join(" ")}`,
    );
}
// PDF는 상대방에게도 전달되므로 주소의 뒷부분을 가린다(U2).
export function maskIp(ip: string | null) {
  if (!ip) return "확인 안 됨";
  return ip.includes(":")
    ? `${ip.split(":").slice(0, 2).join(":")}:*`
    : `${ip.split(".").slice(0, 2).join(".")}.*.*`;
}

// 글꼴에 없는 원문자(①~⑳)는 원과 숫자로 그린다.
const widthOf = (font: PDFFont, text: string, size: number) =>
  Array.from(text).reduce(
    (sum, c) => sum + (CIRCLED.test(c) ? size : font.widthOfTextAtSize(c, size)),
    0,
  );
function drawLine(
  page: PDFPage,
  font: PDFFont,
  line: string,
  from: number,
  bottom: number,
  size: number,
  color: typeof INK,
) {
  let x = from;
  for (const part of line.split(/([①-⑳])/).filter(Boolean)) {
    if (CIRCLED.test(part)) {
      const digits = String(part.charCodeAt(0) - 0x2460 + 1);
      const small = size * (digits.length > 1 ? 0.52 : 0.68);
      const middle = bottom + size * 0.34;
      page.drawCircle({
        x: x + size / 2,
        y: middle,
        size: size * 0.44,
        borderColor: color,
        borderWidth: 0.6,
      });
      page.drawText(digits, {
        x: x + (size - font.widthOfTextAtSize(digits, small)) / 2,
        y: middle - small * 0.36,
        size: small,
        font,
        color,
      });
      x += size;
    } else {
      page.drawText(part, { x, y: bottom, size, font, color });
      x += font.widthOfTextAtSize(part, size);
    }
  }
}

const DPI = 150;
const STRIP = { top: 34, bottom: 64 };
// 올린 쪽 하나. 그림 위에 서명, 이름, 날짜를 정한 자리에 넣는다(P5·P9).
async function imagePage(
  doc: PDFDocument,
  font: PDFFont,
  image: Buffer,
  number: number,
  { upload }: Snapshot,
  signatures: SignedParty[],
) {
  const picture = await doc.embedJpg(image);
  const width = (picture.width * 72) / DPI;
  const height = (picture.height * 72) / DPI;
  // 좁은 쪽에서도 문서번호와 받은 사람 표시가 잘리지 않게 한다.
  const page = doc.addPage([Math.max(width, 420), height + STRIP.top + STRIP.bottom]);
  page.drawImage(picture, { x: 0, y: STRIP.bottom, width, height });
  for (const mark of upload?.marks ?? []) {
    const signed = signatures.find((s) => s.party === mark.party);
    if (mark.page !== number || !signed) continue;
    const box = {
      x: (mark.x / UNIT) * width,
      y: STRIP.bottom + height - ((mark.y + mark.h) / UNIT) * height,
      w: (mark.w / UNIT) * width,
      h: (mark.h / UNIT) * height,
    };
    if (mark.kind === "sign" && signed.signature.type === "drawn") {
      const scale = Math.min(box.w / PAD.width, box.h / PAD.height);
      page.drawSvgPath(strokePath(signed.signature.strokes), {
        x: box.x,
        y: box.y + box.h,
        scale,
        borderColor: INK,
        borderWidth: 7,
      });
      continue;
    }
    const text = markText(mark.kind, signed);
    const size = Math.min(box.h * 0.75, (box.w / Math.max(1, widthOf(font, text, 100))) * 100);
    drawLine(page, font, text, box.x, box.y + box.h * 0.22, size, INK);
  }
}
// 화면에서도 같은 값을 보여 준다.
const markText = (kind: MarkKind, s: SignedParty) => (kind === "date" ? s.at.slice(0, 10) : s.name);

export async function contractPdf(input: {
  snapshot: Snapshot;
  // 올린 계약의 쪽 그림. 서식으로 쓴 계약이면 비어 있다.
  images?: Buffer[];
  number: string;
  hash: string;
  signatures: SignedParty[];
}) {
  const { snapshot, images = [], number, hash, signatures } = input;
  const { bytes, characters } = await loadFont();
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // 나눔고딕 복합 글리프는 부분 포함 시 일부 PDF 렌더러에서 빠져 전체 글꼴을 포함한다.
  const font = await doc.embedFont(bytes, { subset: false });
  for (const [i, image] of images.entries())
    await imagePage(doc, font, image, i + 1, snapshot, signatures);
  const scanned = images.length;
  let page = doc.addPage(SIZE);
  let y = TOP;
  const room = (height: number) => {
    if (y - height >= BOTTOM) return;
    page = doc.addPage(SIZE);
    y = TOP;
  };
  const charWidth = (char: string, size: number) => widthOf(font, char, size);
  const draw = (line: string, from: number, bottom: number, size: number, color: typeof INK) =>
    drawLine(page, font, line, from, bottom, size, color);
  const wrap = (text: string, width: number, size: number) =>
    lineBreaks(text).flatMap((source) => {
      const lines: string[] = [];
      let line = "";
      let used = 0;
      for (const char of source) {
        if (!printable(char, characters))
          throw new ContractError(
            "INPUT",
            "완료 문서에 넣을 수 없는 글자가 있습니다. 계약 담당자에게 알려 주세요.",
          );
        const w = charWidth(char, size);
        if (line && used + w > width) {
          lines.push(line);
          line = "";
          used = 0;
        }
        line += char;
        used += w;
      }
      return [...lines, line];
    });
  const write = (
    text: string,
    {
      size = 10.5,
      x = LEFT,
      color = INK,
      gap = 0,
    }: { size?: number; x?: number; color?: typeof INK; gap?: number } = {},
  ) => {
    const leading = size * 1.65;
    for (const line of wrap(text, LEFT + WIDTH - x, size)) {
      room(leading);
      draw(line, x, y - size, size, color);
      y -= leading;
    }
    y -= gap;
  };

  const titleSize = 20;
  for (const line of wrap(snapshot.template.name, WIDTH, titleSize)) {
    const width = Array.from(line).reduce((sum, c) => sum + charWidth(c, titleSize), 0);
    draw(line, (SIZE[0] - width) / 2, y - titleSize, titleSize, INK);
    y -= titleSize * 1.5;
  }
  y -= 14;
  for (const { title, text } of paragraphs(snapshot)) {
    // 제목만 쪽 끝에 남지 않게 한다.
    room(40);
    write(title, { size: 11.5, gap: 1 });
    write(text, { gap: 9 });
  }

  const external = Boolean(snapshot.external);
  room(40);
  y -= 6;
  if (snapshot.upload)
    write(
      `올린 PDF ${scanned}쪽을 그림으로 바꿔 서명했습니다. 원본 파일의 해시(SHA-256): ${snapshot.upload.fileHash}`,
      { size: 9, color: SOFT, gap: 8 },
    );
  write("서명", { size: 13, gap: 4 });
  for (const s of signatures) {
    // 긴 직함이 여러 줄이어도 이름과 서명이 다른 쪽으로 갈라지지 않게 한다.
    room(240);
    write(`${partyName(s.party, external)} · ${s.title ? `${s.title} ` : ""}${s.name}`, {
      size: 11.5,
    });
    if (s.consentChoice)
      write(`동의 선택: ${CONSENT_CHOICE_NAMES[s.consentChoice]}`, { size: 10.5 });
    write(`${s.at} (회사 시간)`, { size: 9, color: SOFT, gap: 2 });
    if (s.signature.type === "typed") write(s.signature.name, { size: 20, gap: 8 });
    else {
      const scale = 150 / PAD.width;
      room(PAD.height * scale + 10);
      page.drawSvgPath(strokePath(s.signature.strokes), {
        x: LEFT,
        y,
        scale,
        borderColor: INK,
        borderWidth: 7,
      });
      y -= PAD.height * scale + 10;
    }
  }

  room(150);
  y -= 8;
  write("서명 기록", { size: 13, gap: 4 });
  for (const s of signatures) {
    room(70);
    write(`${partyName(s.party, external)} ${s.name}`, { size: 10 });
    const checks = [
      s.link ? "안내 링크" : "비밀번호",
      s.link ? "시험용 본인 확인(이름·휴대폰 번호 대조)" : "시험용 휴대폰 인증",
      ...(s.secondFactor ? ["인증 앱 번호"] : []),
    ];
    for (const row of [
      `서명 시각: ${s.at} (회사 시간)`,
      ...(s.consentChoice ? [`동의 선택: ${CONSENT_CHOICE_NAMES[s.consentChoice]}`] : []),
      `확인 방법: ${checks.join(", ")}`,
      ...(s.batch ? ["서명 방식: 공통 본문과 변동 내용 표를 확인하고 일괄 서명"] : []),
      `브라우저: ${s.browser}`,
      `접속 주소: ${maskIp(s.ip)}`,
    ])
      write(row, { size: 9, x: LEFT + 12, color: SOFT });
    y -= 6;
  }
  write(`서명한 내용의 해시(SHA-256): ${hash}`, { size: 8.5, color: SOFT, gap: 4 });
  write(
    "휴대폰 인증은 시험용이며 본인을 확인하지 않았습니다. 접속 주소는 참고용입니다. 해시는 앱에 저장된 내용과 같은지 확인하는 값이며 공인된 전자서명이나 시각 확인이 아닙니다.",
    { size: 8.5, color: SOFT },
  );

  const pages = doc.getPages();
  for (const [i, p] of pages.entries()) {
    const small = { size: 8.5, font, color: SOFT };
    // 올린 쪽은 크기가 저마다 다르다. 위아래에 덧붙인 여백에 적어 계약 내용을 가리지 않는다.
    const { width, height } = p.getSize();
    const top = i < scanned ? height - 20 : 800;
    p.drawText(TEST_MARK, { x: LEFT, y: top, size: 11, font, color: INK });
    p.drawText(`문서번호 ${number}`, { x: LEFT, y: 46, ...small });
    const count = `${i + 1} / ${pages.length}쪽`;
    const right = width - LEFT - font.widthOfTextAtSize(count, small.size);
    p.drawText(count, { x: right, y: 46, ...small });
  }
  // 이름과 금액을 PDF 정보에 넣지 않는다.
  doc.setTitle(`전자계약 ${number}`);
  doc.setAuthor("");
  doc.setCreator("HR PLEXUS 전자계약(시험용)");
  return Buffer.from(await doc.save());
}

// 원본은 그대로 두고 모든 쪽 아래에 받은 사람과 시각을 덧붙인 사본을 만든다(U3).
// 원본에 들어 있는 글꼴을 그대로 써서 글꼴을 한 번 더 넣지 않는다.
export async function stampCopy(original: Uint8Array, line: string) {
  const { glyphs, characters } = await loadFont();
  const text = Array.from(line)
    .map((c) => (characters.has(c.codePointAt(0) ?? 0) ? c : "?"))
    .join("");
  const hex = glyphs
    .layout(text)
    .glyphs.map((g) => g.id.toString(16).padStart(4, "0"))
    .join("");
  const doc = await PDFDocument.load(original, { updateMetadata: false });
  for (const page of doc.getPages()) {
    const [font] = page.node.Resources()?.lookup(PDFName.of("Font"), PDFDict).keys() ?? [];
    if (!font) throw new Error("PDF 글꼴을 찾을 수 없음");
    page.pushOperators(
      pushGraphicsState(),
      setFillingGrayscaleColor(0.38),
      beginText(),
      setFontAndSize(font, 8.5),
      setTextMatrix(1, 0, 0, 1, LEFT, 30),
      showText(PDFHexString.of(hex)),
      endText(),
      popGraphicsState(),
    );
  }
  return Buffer.from(await doc.save());
}
