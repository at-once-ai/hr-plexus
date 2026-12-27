// PDF를 올려 계약을 만들거나 파일을 바꾼다.
export async function sendPdf(file: File, options: object) {
  const form = new FormData();
  form.set("file", file);
  form.set("options", JSON.stringify(options));
  let response: Response;
  let data: { error?: unknown; result?: unknown };
  try {
    response = await fetch("/api/econtract/upload", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      body: form,
    });
    data = await response.json();
  } catch {
    throw new Error(
      "처리 결과를 확인하지 못했습니다. 이미 만들어졌을 수 있으니 계약 목록에서 확인한 뒤 다시 시도하세요.",
    );
  }
  if (!response.ok)
    throw new Error(typeof data.error === "string" ? data.error : "처리하지 못했습니다.");
  return data.result as { id: string; revision: number };
}
