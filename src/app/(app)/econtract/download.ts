import { ApiFailure } from "../client-task";

const LOST = "내려받지 못했습니다. 잠시 뒤 다시 시도하세요.";
// 서버가 준 PDF를 파일로 저장한다. 직원 화면과 외부인 화면이 함께 쓴다.
export async function downloadPdf(url: string, input: object) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  } catch {
    throw new Error(LOST);
  }
  if (!response.ok) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiFailure(error ?? LOST, response.status);
  }
  const name = /filename="([A-Z0-9-]+\.pdf)"/.exec(
    response.headers.get("content-disposition") ?? "",
  )?.[1];
  const object = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = object;
  link.download = name ?? "econtract.pdf";
  link.click();
  setTimeout(() => URL.revokeObjectURL(object), 1000);
}
