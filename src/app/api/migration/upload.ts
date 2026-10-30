import { MAX_FILE_BYTES } from "@/modules/migration";

// 이관 파일 요청 읽기(PRD 14.4-13): 요청 크기를 읽기 전에 확인하고, 형식이 맞는 값만 넘긴다.
// 파일은 메모리에서만 읽고 저장하지 않는다.

// 파일 외 양식 값(기준일, 구분자)을 위한 여유
const FORM_OVERHEAD = 64 * 1024;

export type Upload = { file: Uint8Array; baseDate: string };
export type UploadError = { error: string; status: number };

export async function readUpload(request: Request): Promise<Upload | UploadError> {
  const length = Number(request.headers.get("content-length"));
  if (!request.headers.get("content-length") || !Number.isFinite(length)) {
    return { error: "요청 크기를 알 수 없습니다. 다시 올려 주세요.", status: 411 };
  }
  if (length > MAX_FILE_BYTES + FORM_OVERHEAD) {
    return { error: "크기 제한: 파일은 10MB까지 올릴 수 있습니다.", status: 413 };
  }
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data")) {
    return { error: "파일을 고르세요.", status: 400 };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { error: "요청을 읽을 수 없습니다.", status: 400 };
  }
  const file = form.get("file");
  const baseDate = form.get("baseDate");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "파일을 고르세요.", status: 400 };
  }
  if (file.size > MAX_FILE_BYTES) {
    return { error: "크기 제한: 파일은 10MB까지 올릴 수 있습니다.", status: 413 };
  }
  if (typeof baseDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(baseDate)) {
    return { error: "날짜 형식: 이관 기준일을 2026-11-01처럼 고르세요.", status: 400 };
  }
  return { file: new Uint8Array(await file.arrayBuffer()), baseDate };
}
