import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

// 루트에 우연히 설치된 별도 사본이 아니라 ExcelJS가 실제로 쓰는 의존성을 검증한다.
const requireExcel = createRequire(createRequire(import.meta.url).resolve("exceljs"));
const unzipper = requireExcel("unzipper") as {
  Extract(options: { path: string }): NodeJS.WritableStream & { promise(): Promise<void> };
  Open: { buffer(data: Buffer): Promise<{ extract(options: { path: string }): Promise<void> }> };
};
const JSZip = requireExcel("jszip") as typeof import("jszip");

describe("ExcelJS 보안 의존성 호환성", () => {
  it.each(["stream", "directory"] as const)(
    "%s 추출은 형제 접두사·역슬래시 경로 우회를 막고 정상 파일은 보존한다",
    async (mode) => {
      // 모든 공격 경로와 정리 대상은 이 시험이 만든 단일 임시 폴더 안에 한정한다.
      const root = await mkdtemp(resolve(".data", "zip-security-"));
      const target = resolve(root, "dest");
      try {
        const zip = new JSZip();
        zip.file("../dest-evil/escaped.txt", "blocked", { createFolders: false });
        zip.file("..\\dest-evil\\escaped-win.txt", "blocked", { createFolders: false });
        zip.file("nested/ok.txt", "정상", { createFolders: false });
        const data = await zip.generateAsync({ type: "nodebuffer" });
        if (mode === "stream") {
          const extractor = unzipper.Extract({ path: target });
          const done = extractor.promise();
          Readable.from([data]).pipe(extractor);
          await done;
        } else {
          const directory = await unzipper.Open.buffer(data);
          await directory.extract({ path: target });
        }
        expect(await readdir(root)).toEqual(["dest"]);
        expect(await readFile(resolve(target, "nested/ok.txt"), "utf8")).toBe("정상");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("ExcelJS 버퍼 저장·읽기 및 unzipper 기반 스트림 읽기를 유지한다", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("인사");
    sheet.addRow(["사번", "이름"]);
    sheet.addRow(["20260001", "합성사원"]);
    const buffer = await workbook.xlsx.writeBuffer();
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buffer);
    expect(loaded.getWorksheet("인사")?.getCell("B2").value).toBe("합성사원");
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([Buffer.from(buffer)]), {
      entries: "emit",
      sharedStrings: "cache",
      worksheets: "emit",
    });
    const values: unknown[] = [];
    for await (const worksheet of reader) {
      for await (const row of worksheet) values.push(row.getCell(2).value);
    }
    expect(values).toEqual(["이름", "합성사원"]);
  });
});
