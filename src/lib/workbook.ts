import ExcelJS from "exceljs";

// 사용자가 올린 엑셀을 읽는 공통 부분. 파일은 메모리에서만 읽고 저장하지 않는다.

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

// 셀 값을 글자로. 숫자로 적은 사번·코드도 글자로 다룬다.
export function text(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return isoDate(value);
  if ("richText" in value)
    return value.richText
      .map((t) => t.text)
      .join("")
      .trim();
  if ("formula" in value || "sharedFormula" in value) {
    return text((value as { result?: ExcelJS.CellValue }).result ?? null);
  }
  if ("text" in value) return text(value.text as ExcelJS.CellValue);
  if ("error" in value) return String(value.error);
  return "";
}

// 날짜 셀: 엑셀 날짜, 2024-03-01, 2024.03.01, 2024/03/01. 빈 값은 null, 잘못된 값은 undefined.
export function dateValue(value: ExcelJS.CellValue): string | null | undefined {
  if (value && typeof value === "object" && ("formula" in value || "sharedFormula" in value)) {
    return dateValue((value as { result?: ExcelJS.CellValue }).result ?? null);
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : isoDate(value);
  const s = text(value);
  if (s === "") return null;
  const m = /^(\d{4})([-./])(\d{1,2})\2(\d{1,2})\.?$/.exec(s);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[3]), Number(m[4])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return undefined;
  }
  return isoDate(date);
}

// ZIP 목록(중앙 디렉터리)에 적힌 파일별 원래 크기의 합. 압축을 풀기 전에 확인한다.
// ZIP이 아니거나 목록이 깨졌으면 null(엑셀 읽기에서 형식 오류로 처리), ZIP64 표시는 무한대로 본다.
export function unzippedSize(file: Uint8Array): number | null {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const stop = Math.max(0, file.byteLength - 22 - 0xffff);
  for (let i = file.byteLength - 22; i >= stop; i--) {
    if (view.getUint32(i, true) !== 0x06054b50) continue;
    const count = view.getUint16(i + 10, true);
    let offset = view.getUint32(i + 16, true);
    let total = 0;
    for (let n = 0; n < count; n++) {
      if (offset + 46 > file.byteLength || view.getUint32(offset, true) !== 0x02014b50) return null;
      const size = view.getUint32(offset + 24, true);
      if (size === 0xffffffff) return Number.POSITIVE_INFINITY;
      total += size;
      offset +=
        46 +
        view.getUint16(offset + 28, true) +
        view.getUint16(offset + 30, true) +
        view.getUint16(offset + 32, true);
    }
    return total;
  }
  return null;
}

const UNREADABLE =
  "파일 형식: 엑셀(.xlsx) 파일을 읽을 수 없습니다. 템플릿으로 만든 파일을 올리세요.";
// 압축을 푼 크기를 먼저 확인하고 엑셀을 읽는다. 읽을 수 없으면 까닭을 글자로 돌려준다.
export async function openWorkbook(
  file: Uint8Array,
  maxMegabytes: number,
): Promise<ExcelJS.Workbook | string> {
  const unzipped = unzippedSize(file);
  // 크기를 알 수 없는 파일은 열어 보지 않는다.
  if (unzipped === null) return UNREADABLE;
  if (unzipped > maxMegabytes * 1024 * 1024)
    return `크기 제한: 압축을 푼 크기가 ${maxMegabytes}MB를 넘는 파일은 올릴 수 없습니다.`;
  const wb = new ExcelJS.Workbook();
  try {
    // 서버 검증은 실제 값과 업무 규칙으로 한다. 화면용 드롭다운을 수십만 셀의
    // 객체로 펼칠 필요가 없다. 재저장하는 errorFile은 이 경로를 쓰지 않아 규칙을 보존한다.
    await wb.xlsx.load(Buffer.from(file) as unknown as ArrayBuffer, {
      ignoreNodes: ["dataValidations"],
    });
  } catch {
    return UNREADABLE;
  }
  return wb;
}
