import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument } from "pdf-lib";

// 합성 계약서 PDF. 실제 계약이나 개인정보를 쓰지 않는다.
export async function syntheticPdf(pages = 2, size: [number, number] = [595, 842]) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(readFileSync("assets/fonts/NanumGothic-Regular.ttf"), {
    subset: false,
  });
  for (let n = 1; n <= pages; n++) {
    const page = doc.addPage(size);
    page.drawText(`합성 거래 계약서 ${n}쪽`, { x: 60, y: size[1] - 90, size: 20, font });
    for (let i = 1; i <= 12; i++)
      page.drawText(`제${i}조 회사와 상대방은 서로 성실하게 지킨다.`, {
        x: 60,
        y: size[1] - 110 - i * 30,
        size: 12,
        font,
      });
  }
  return Buffer.from(await doc.save());
}
// 객체를 그대로 적어 특수한 PDF를 만든다. catalog와 extra로 위험한 요소를 넣는다.
export function rawPdf(
  catalog = "",
  extra: string[] = [],
  trailer = "",
  { page = "", xobject = "", draw = "" } = {},
) {
  const text = `BT /F1 24 Tf 60 700 Td (synthetic) Tj ET ${draw}`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog}>>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R ${page} /Resources << /Font << /F1 5 0 R >> /XObject << ${xobject} >> >> >>`,
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...extra,
  ];
  let body = "%PDF-1.5\n";
  const at = objects.map((object, i) => {
    const from = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(from).padStart(10, "0")} 00000 n \n`;
  });
  const size = objects.length + 1;
  return Buffer.from(
    `${body}xref\n0 ${size}\n0000000000 65535 f \n${at.join("")}trailer\n<< /Size ${size} /Root 1 0 R ${trailer}>>\nstartxref\n${body.length}\n%%EOF`,
    "latin1",
  );
}
// 한 변이 side인 그림을 count장 넣는다. 압축하면 작지만 풀면 크다.
export function imagePdf(side: number, count: number, broken = false) {
  const data = broken ? "xx" : deflateSync(Buffer.alloc(side * side * 3, 200)).toString("latin1");
  const ids = Array.from({ length: count }, (_, i) => i);
  return rawPdf(
    "",
    ids.map(
      (i) =>
        `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${broken ? "DCTDecode" : "FlateDecode"} /N ${i} /Length ${data.length} >>\nstream\n${data}\nendstream`,
    ),
    "",
    {
      xobject: ids.map((i) => `/I${i} ${i + 6} 0 R`).join(" "),
      draw: ids.map((i) => `q 100 0 0 100 60 ${100 + i} cm /I${i} Do Q`).join(" "),
    },
  );
}
// 압축한 본문의 뒤를 잘라 낸 파일
export function truncatedPdf() {
  const lines = Array.from(
    { length: 60 },
    (_, i) => `BT /F1 9 Tf 60 ${600 - i * 9} Td (line ${i} ${(i * 7919) % 1000}) Tj ET`,
  );
  const whole = deflateSync(Buffer.from(lines.join("\n")));
  const data = whole.subarray(0, Math.floor(whole.length / 2)).toString("latin1");
  return rawPdf(
    "",
    [
      `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream`,
    ],
    "",
    { xobject: "/X 6 0 R", draw: "/X Do" },
  );
}
// PDF에는 작다고 적고 머리글의 실제 크기는 30000×30000인 JPEG
export function lyingJpegPdf() {
  const data = Buffer.from("ffd8ffc0001108753075300301220002110103110100ffd9", "hex").toString(
    "latin1",
  );
  return rawPdf(
    "",
    [
      `<< /Type /XObject /Subtype /Image /Width 100 /Height 100 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n${data}\nendstream`,
    ],
    "",
    { xobject: "/I 6 0 R", draw: "q 100 0 0 100 60 100 cm /I Do Q" },
  );
}
export const MARKS = [
  { page: 1, party: "company", kind: "name", x: 1000, y: 8000, w: 1500, h: 300 },
  { page: 2, party: "company", kind: "sign", x: 1000, y: 8000, w: 2400, h: 800 },
  { page: 2, party: "employee", kind: "sign", x: 6000, y: 8000, w: 2400, h: 800 },
  { page: 2, party: "employee", kind: "date", x: 6000, y: 9000, w: 1700, h: 300 },
];
