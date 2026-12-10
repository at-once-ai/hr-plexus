// 승인된 ExcelJS4.4.0 원본 또는 이 스크립트의 정확한 결과만 허용한다.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ORIGINAL_HASH = "80bef10ff2990d16694efc43193d842f968479d379ac292ba95643e5e9e09f52";
const ORIGINAL = "stream.on('end', () => {";
const PATCHED = `${ORIGINAL}
    // 읽기 쪽이 끝나기 전 unzipper가 보낸 조기 end는 무시한다.
    if (stream.readableEnded === false) return;`;
const hash = (source) => createHash("sha256").update(source).digest("hex");

export function prepareSource(source, version, unzipperVersion) {
  if (version !== "4.4.0" || unzipperVersion !== "0.12.5") {
    throw new Error("ExcelJS 스트림 패치: 승인되지 않은 의존성 버전입니다.");
  }
  if (hash(source) === ORIGINAL_HASH) return source.replace(ORIGINAL, PATCHED);
  // 역변환까지 원본 해시와 같아야 하므로 임의로 수정된 파일은 멱등 성공하지 않는다.
  if (source.includes(PATCHED) && hash(source.replace(PATCHED, ORIGINAL)) === ORIGINAL_HASH) {
    return source;
  }
  throw new Error("ExcelJS 스트림 패치: 원본/승인 결과와 다른 파일입니다.");
}

export function applyPatch() {
  const require = createRequire(import.meta.url);
  const requireExcel = createRequire(require.resolve("exceljs"));
  const version = requireExcel("./package.json").version;
  const unzipperVersion = requireExcel("unzipper/package.json").version;
  const path = requireExcel.resolve("./lib/utils/iterate-stream.js");
  const source = readFileSync(path, "utf8");
  const patched = prepareSource(source, version, unzipperVersion);
  if (source !== patched) writeFileSync(path, patched, "utf8");
  console.log("ExcelJS 스트림 고정 패치 확인 완료 (4.4.0 / unzipper 0.12.5)");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  applyPatch();
}
