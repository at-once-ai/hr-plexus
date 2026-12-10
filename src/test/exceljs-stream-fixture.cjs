// 시험 전용 자식 프로세스에서 정상/손상 입력을 유한 시간 검증한다.
const assert = require("node:assert/strict");
const { createReadStream } = require("node:fs");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { Readable } = require("node:stream");
const ExcelJS = require("exceljs");

async function main() {
  const mode = process.argv[2];
  const workbook = new ExcelJS.Workbook();
  for (let i = 0; i < 5; i++) {
    const sheet = workbook.addWorksheet(`합성${i}`);
    sheet.addRow(["공유 문자열", i]);
    sheet.addRow(["공유 문자열", i + 10]);
  }
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  if (mode.startsWith("truncated") || mode === "invalid") {
    const requireExcel = createRequire(require.resolve("exceljs"));
    const unzipper = requireExcel("unzipper");
    // ExcelJS가 실제 사용하는 파서와 반복기를 연결해 파서 오류 전파를 확인한다.
    const iterate = requireExcel("./lib/utils/iterate-stream.js");
    const limit =
      mode === "truncated-middle"
        ? Math.floor(buffer.length / 2)
        : mode === "truncated-tail"
          ? buffer.length - 10
          : 60;
    const damaged = mode.startsWith("truncated")
      ? buffer.subarray(0, limit)
      : Buffer.from("invalid zip");
    const parser = unzipper.Parse({ forceStream: true });
    const result = (async () => {
      for await (const entry of iterate(parser)) {
        entry.autodrain();
      }
    })();
    Readable.from([damaged]).pipe(parser);
    await assert.rejects(result);
    parser.destroy();
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([damaged]), {
      sharedStrings: "cache",
      worksheets: "emit",
    });
    await assert.rejects(async () => {
      for await (const sheet of reader) {
        for await (const row of sheet) void row;
      }
    });
    console.log(JSON.stringify({ mode, rejected: true }));
    return;
  }
  const root = await mkdtemp(resolve(".data", "xlsx-stream-"));
  try {
    const path = resolve(root, "synthetic.xlsx");
    await writeFile(path, buffer);
    const count = 30;
    for (let attempt = 0; attempt < count; attempt++) {
      const input = mode === "file" ? createReadStream(path) : Readable.from([buffer]);
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {
        entries: "emit",
        sharedStrings: "cache",
        worksheets: "emit",
      });
      const actual = [];
      for await (const sheet of reader) {
        const rows = [];
        for await (const row of sheet) rows.push([row.getCell(1).value, row.getCell(2).value]);
        actual.push({ name: sheet.name, rows });
      }
      assert.deepEqual(
        actual,
        Array.from({ length: 5 }, (_, i) => ({
          name: `합성${i}`,
          rows: [
            ["공유 문자열", i],
            ["공유 문자열", i + 10],
          ],
        })),
      );
    }
    console.log(JSON.stringify({ mode, count, sheetsPerRead: 5 }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
