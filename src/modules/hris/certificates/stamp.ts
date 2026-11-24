import sharp from "sharp";
import { CertificateError, STAMP_BYTES } from "./fields";

// 전송 크기는 업로드 경계에서 먼저 검사한다. 이 함수는 실제 디코딩·치수를 다시 검증한다.
export async function normalizeStamp(input: Uint8Array) {
  try {
    if (
      !input.length ||
      input.length > STAMP_BYTES ||
      !Buffer.from(input.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      throw new Error();
    const pipeline = sharp(input, {
      limitInputPixels: 512 * 512,
      failOn: "warning",
      animated: true,
    });
    const metadata = await pipeline.metadata();
    if (
      metadata.format !== "png" ||
      !metadata.width ||
      !metadata.height ||
      metadata.width > 512 ||
      metadata.height > 512 ||
      (metadata.pages ?? 1) !== 1
    )
      throw new Error();
    const result = await pipeline.png({ compressionLevel: 9 }).toBuffer();
    if (result.length > STAMP_BYTES) throw new Error();
    return result;
  } catch {
    throw new CertificateError(
      "STAMP",
      "직인은 256KiB 이하, 각 변 512px 이하의 단일 PNG로 올려 주세요.",
    );
  }
}
