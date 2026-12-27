import { MAX_FILE_BYTES } from "@/modules/migration";

// 이관 파일 요청 읽기(PRD 14.4-13): 요청 크기를 읽기 전에 확인하고, 형식이 맞는 값만 넘긴다.
// 파일은 메모리에서만 읽고 저장하지 않는다.

// 파일 외 양식 값(기준일, 구분자)을 위한 여유
const FORM_OVERHEAD = 64 * 1024;

export type Upload = { file: Uint8Array; baseDate: string };
export type HistoryUpload = { file: Uint8Array; consent: boolean };
export type UploadError = { error: string; status: number };

// 크기·형식을 확인하고 파일과 양식 값을 읽는다
// 전자계약 일괄 등록도 크기만 달리해 쓴다.
export async function readForm(
  request: Request,
  maxBytes = MAX_FILE_BYTES,
): Promise<{ file: File; form: FormData } | UploadError> {
  const length = Number(request.headers.get("content-length"));
  if (!request.headers.get("content-length") || !Number.isFinite(length)) {
    return { error: "요청 크기를 알 수 없습니다. 다시 올려 주세요.", status: 411 };
  }
  const tooBig = `크기 제한: 파일은 ${maxBytes / 1024 / 1024}MB까지 올릴 수 있습니다.`;
  if (length > maxBytes + FORM_OVERHEAD) {
    return { error: tooBig, status: 413 };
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
  if (!(file instanceof File) || file.size === 0) {
    return { error: "파일을 고르세요.", status: 400 };
  }
  if (file.size > maxBytes) {
    return { error: tooBig, status: 413 };
  }
  return { file, form };
}

export async function readUpload(request: Request): Promise<Upload | UploadError> {
  const read = await readForm(request);
  if ("error" in read) return read;
  const baseDate = read.form.get("baseDate");
  if (typeof baseDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(baseDate)) {
    return { error: "날짜 형식: 이관 기준일을 2026-11-01처럼 고르세요.", status: 400 };
  }
  return { file: new Uint8Array(await read.file.arrayBuffer()), baseDate };
}

// 과거 이력 이관(PRD 14.4-12): 기준일은 표준 이관 것을 쓰고, 반영할 때 책임 동의 값을 받는다
export async function readHistoryUpload(request: Request): Promise<HistoryUpload | UploadError> {
  const read = await readForm(request);
  if ("error" in read) return read;
  return {
    file: new Uint8Array(await read.file.arrayBuffer()),
    consent: read.form.get("consent") === "yes",
  };
}
