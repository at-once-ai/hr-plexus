import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const requireExcel = createRequire(require.resolve("exceljs"));
const { prepareSource } = require("../../scripts/patch-exceljs.mjs") as {
  prepareSource(source: string, version: string, unzipperVersion: string): string;
};
const iterate = requireExcel("./lib/utils/iterate-stream.js") as (
  stream: PassThrough,
) => AsyncGenerator<Buffer>;
const patched = readFileSync(requireExcel.resolve("./lib/utils/iterate-stream.js"), "utf8");
const original = patched.replace(
  "\n    // 읽기 쪽이 끝나기 전 unzipper가 보낸 조기 end는 무시한다.\n    if (stream.readableEnded === false) return;",
  "",
);

describe("ExcelJS 스트림 고정 패치", () => {
  it("원본 해시/버전을 확인하고 정확한 결과에만 멱등 성공한다", () => {
    expect(createHash("sha256").update(original).digest("hex")).toBe(
      "80bef10ff2990d16694efc43193d842f968479d379ac292ba95643e5e9e09f52",
    );
    expect(patched).not.toBe(original);
    expect(prepareSource(original, "4.4.0", "0.12.5")).toBe(patched);
    expect(prepareSource(patched, "4.4.0", "0.12.5")).toBe(patched);
    expect(() => prepareSource(`${original}\n`, "4.4.0", "0.12.5")).toThrow();
    expect(() => prepareSource(`${patched}\n`, "4.4.0", "0.12.5")).toThrow();
    expect(() => prepareSource(original, "4.4.1", "0.12.5")).toThrow();
    expect(() => prepareSource(original, "4.4.0", "0.10.14")).toThrow();
  });

  it("조기 end 뒤에도 읽기를 계속하고 실제 end에서 종료한다", async () => {
    const stream = new PassThrough();
    const reader = iterate(stream);
    const first = reader.next();
    stream.emit("end");
    stream.write("첫째");
    expect((await first).value?.toString()).toBe("첫째");
    const second = reader.next();
    stream.end("둘째");
    expect((await second).value?.toString()).toBe("둘째");
    expect((await reader.next()).done).toBe(true);
    expect(stream.readableEnded).toBe(true);
  });

  it("빈 스트림 정상 종료와 대기 중 오류를 전달한다", async () => {
    const empty = new PassThrough();
    const done = iterate(empty).next();
    empty.end();
    expect((await done).done).toBe(true);
    const broken = new PassThrough();
    const pending = iterate(broken).next();
    const rejection = expect(pending).rejects.toThrow("합성 오류");
    broken.destroy(new Error("합성 오류"));
    await rejection;
  });

  it.each(["memory", "file", "truncated", "truncated-middle", "truncated-tail", "invalid"])(
    "%s 입력에서 완전한 행/시트를 읽거나 손상 오류로 종료한다",
    (mode) => {
      // 자식이 멈추면 제한 시간 후 반드시 실패한다. 실패를 재시도하지 않는다.
      const result = spawnSync(process.execPath, ["src/test/exceljs-stream-fixture.cjs", mode], {
        encoding: "utf8",
        timeout: 20_000,
        windowsHide: true,
      });
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      const summary = JSON.parse(result.stdout);
      if (mode === "memory" || mode === "file") {
        expect(summary).toEqual({ mode, count: 30, sheetsPerRead: 5 });
      } else {
        expect(summary).toEqual({ mode, rejected: true });
      }
    },
  );
});
