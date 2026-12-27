// 올린 PDF를 쪽마다 JPEG로 바꾸는 별도 프로세스(PRD 5.8 P1). 앱이 비밀값·네트워크 정보 없이 실행하고
// 시간과 메모리를 제한한다. 표준입력으로 PDF를 받고, 표준출력으로 결과만 내보낸다. 파일을 쓰지 않는다.
// 출력: JSON 한 줄({ pages: [{ width, height, bytes }], omitted } 또는 { error }) 다음에 JPEG를 차례로 붙인다.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [maxPages, maxTotal, font] = [
  Number(process.argv[2]),
  Number(process.argv[3]),
  process.argv[4],
];
const DPI = 150;
const MAX_SIDE = 2400;
const QUALITIES = [88, 75, 60, 45];
// A4를 600dpi로 스캔한 그림까지. 더 큰 그림이 있으면 풀기 전에 거절한다.
const MAX_IMAGE_PIXELS = 36_000_000;
const fail = (error) => {
  process.stdout.write(`${JSON.stringify({ error })}\n`, () => process.exit(0));
  return new Promise(() => {});
};

// 그림은 V8 메모리 한도 밖에 쌓이므로 프로세스 전체 사용량을 직접 재서 넘으면 끝낸다. 부모도 따로 잰다(Linux).
const maxMemory = Number(process.argv[5]);
setInterval(() => {
  if (process.memoryUsage.rss() > maxMemory) void fail("memory");
}, 20).unref();

// 내용이 빠진 채 그려졌다는 것은 라이브러리의 경고로만 알 수 있다. 하나라도 있으면 파일을 받지 않는다.
const LOST = [
  /Unable to decode image|Image dimensions are missing|ignoring the rest of the image data|without finding an EOI/,
  /Skipping invalid|Invalid stream|Unterminated string|loadFont - .*failed|_parsedAnnotations/,
  /(getOperatorList|getContentStream|handleTilingType|parseShading|buildFontPaths|parseAppearanceStream|getPathGenerator) - ignoring (?!beginMarked)/,
];
let broken = "";
console.warn = (message) => {
  const text = String(message);
  if (text.includes("maximum allowed size")) broken = "memory";
  else if (LOST.some((lost) => lost.test(text))) broken ||= "broken";
};
// 압축이 깨진 것은 안내(info)로만 알려 준다. 나머지 안내는 정상 PDF에서도 많이 나온다.
console.info = (message) => {
  if (String(message).includes("in flate stream")) broken ||= "broken";
};
console.log = () => {};

// PDF에 적힌 크기와 달리 실제로는 아주 큰 그림(JPEG, JPEG 2000)이 있는지 풀기 전에 머리글로 확인한다.
function* places(file, hex) {
  for (let at = file.indexOf(hex, 0, "hex"); at >= 0; at = file.indexOf(hex, at + 1, "hex"))
    yield at;
}
function hugeImage(file) {
  const over = (width, height) => width * height > MAX_IMAGE_PIXELS;
  for (const from of places(file, "ffd8ff")) {
    let at = from + 2;
    while (at + 9 < file.length && file[at] === 0xff) {
      const marker = file[at + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (over(file.readUInt16BE(at + 7), file.readUInt16BE(at + 5))) return true;
        break;
      }
      at += marker === 0xff ? 1 : 2 + file.readUInt16BE(at + 2);
    }
  }
  for (const at of places(file, "ff4fff51"))
    if (at + 16 <= file.length && over(file.readUInt32BE(at + 8), file.readUInt32BE(at + 12)))
      return true;
  return false;
}

async function read() {
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  return Buffer.concat(parts);
}

// 인쇄하지 않도록 표시된 메모·글상자와, 그림에 나타나지 않는 메모의 글
function dropped({ subtype, annotationFlags = 0, contentsObj, fieldValue }) {
  if (subtype === "Link" || subtype === "Popup" || annotationFlags & 2) return false;
  if (subtype === "FileAttachment") return true;
  const printed = annotationFlags & 4;
  if (subtype === "Widget") return !printed && Boolean(fieldValue?.length);
  if (!printed && !(annotationFlags & 32)) return true;
  return subtype !== "FreeText" && Boolean(contentsObj?.str?.trim());
}
async function layersDiffer(doc) {
  const shown = async (intent) =>
    JSON.stringify(
      [...(await doc.getOptionalContentConfig({ intent }))].map(([id, group]) => [
        id,
        group.visible,
      ]),
    );
  return (await shown("display")) !== (await shown("print"));
}
async function attached(doc) {
  const files = await doc.getAttachments();
  return files && (files.size ?? Object.keys(files).length);
}

async function main() {
  const file = await read();
  if (file.subarray(0, 1024).indexOf("%PDF-") < 0) return fail("invalid");
  // 전자서명은 서명 뒤에 위치를 채워야 해서 항상 압축되지 않은 채로 있다.
  if (/\/ByteRange\s*(\[\s*\d+\s+\d+\s+\d+\s+\d+|\d+\s+\d+\s+R\b)/.test(file.toString("latin1")))
    return fail("signed");
  if (hugeImage(file)) return fail("memory");

  const require = createRequire(import.meta.url);
  const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");
  // 글꼴이 들어 있지 않은 PDF도 PC마다 다르게 보이지 않도록 앱의 글꼴 하나만 대신 쓴다.
  GlobalFonts.registerFromPath(font, "sans-serif");
  for (const name of ["serif", "monospace"]) GlobalFonts.registerFromPath(font, name);
  const root = dirname(require.resolve("pdfjs-dist/package.json"));
  const pdfjs = await import(pathToFileURL(join(root, "legacy/build/pdf.mjs")).href);
  const folder = (name) => `${join(root, name)}/`.replaceAll("\\", "/");

  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(file),
      cMapUrl: folder("cmaps"),
      cMapPacked: true,
      standardFontDataUrl: folder("standard_fonts"),
      wasmUrl: folder("wasm"),
      iccUrl: folder("iccs"),
      disableFontFace: true,
      useSystemFonts: false,
      enableXfa: false,
      isEvalSupported: false,
      // true이면 쪽을 읽다 오류가 났을 때 뒤가 잘린 그림을 성공으로 돌려준다. 끝까지 읽고 경고로 판정한다.
      stopAtErrors: false,
      maxImageSize: MAX_IMAGE_PIXELS,
      // 경고와 안내를 받아 빠진 내용을 알아낸다.
      verbosity: 5,
    }).promise;
  } catch (error) {
    return fail(error?.name === "PasswordException" ? "encrypted" : "invalid");
  }
  const { info } = await doc.getMetadata();
  if (info.EncryptFilterName) return fail("encrypted");
  if (info.IsSignaturesPresent) return fail("signed");
  if (info.IsXFAPresent || info.IsCollectionPresent) return fail("unsupported");
  if (doc.numPages > maxPages) return fail("pages");

  // 한 쪽이 DB의 쪽 한도를 넘지 않게도 한다.
  const budget = Math.min(4_000_000, Math.floor(maxTotal / doc.numPages));
  const pages = [];
  // 화면으로 볼 때는 있지만 그림에는 들어가지 않는 것. 올린 사람에게 알려 원본과 비교하게 한다.
  const omitted = {
    notes: [],
    layers: await layersDiffer(doc),
    files: Boolean(await attached(doc)),
  };
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    if (!(base.width >= 72 && base.height >= 72)) return fail("unsupported");
    const scale = Math.min(DPI / 72, MAX_SIDE / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const width = Math.ceil(viewport.width);
    const height = Math.ceil(viewport.height);
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    // 화면에만 보이고 인쇄되지 않는 메모와 층은 계약 내용으로 넣지 않는다.
    await page.render({ canvas: null, canvasContext: context, viewport, intent: "print" }).promise;
    if (broken) return fail(broken);
    const annotations = await page.getAnnotations({ intent: "any" });
    if (annotations.some((a) => a.fieldType === "Sig")) return fail("signed");
    if (annotations.some(dropped)) omitted.notes.push(n);
    let image;
    for (const quality of QUALITIES) {
      image = await canvas.encode("jpeg", quality);
      if (image.length <= budget) break;
    }
    if (image.length > budget) return fail("size");
    pages.push({ width, height, image });
    page.cleanup();
  }
  const head = pages.map(({ width, height, image }) => ({ width, height, bytes: image.length }));
  const body = Buffer.concat([
    Buffer.from(`${JSON.stringify({ pages: head, omitted })}\n`),
    ...pages.map((p) => p.image),
  ]);
  process.stdout.write(body, () => process.exit(0));
}

main().catch(() => fail("invalid"));
