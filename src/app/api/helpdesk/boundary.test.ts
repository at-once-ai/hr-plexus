import { expect, test } from "vitest";
import { PRIVATE_HEADERS, readHelpdeskJson } from "./boundary";

function request(body: string, headers: Record<string, string> = {}) {
  return new Request("http://localhost:3100/api/helpdesk/ask", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      ...headers,
    },
  });
}
test("본문 읽기 전 크기와 형식·전체 길이·허용 필드를 검사한다", async () => {
  expect(await readHelpdeskJson(request('{"question":"합성"}'), ["question"], 100)).toEqual({
    question: "합성",
  });
  for (const r of [
    request("{}", { "content-length": "99999" }),
    request("{}", { "content-length": "0" }),
    request("{}", { "content-type": "text/plain" }),
    request('{"tenant":"다른회사"}'),
  ])
    await expect(readHelpdeskJson(r, ["question"], 100)).rejects.toThrow();
  expect(PRIVATE_HEADERS["Cache-Control"]).toContain("no-store");
});
test("잘못된 JSON/배열/누적크기·잘못된 UTF-8은 일반 오류로 거부한다", async () => {
  for (const body of ["{", "[]", "null", '"text"', `{"question":"${"가".repeat(100)}"}`])
    await expect(readHelpdeskJson(request(body), ["question"], 100)).rejects.toThrow();
  const bad = new Request("http://localhost:3100", {
    method: "POST",
    body: Uint8Array.from([0xff]),
    headers: { "content-type": "application/json", "content-length": "1" },
  });
  await expect(readHelpdeskJson(bad, [], 100)).rejects.toThrow();
});
test("동의·질문·이스케이프 속성·중첩 조항의 중복 키를 거부한다", async () => {
  for (const body of [
    '{"confirmed":false,"confirmed":true}',
    '{"question":"처음","question":"나중"}',
    '{"confirmed":false,"confi\\u0072med":true}',
    '{"clauses":[{"name":"처음","name":"나중","body":"합성"}]}',
    '{"clauses":[{"name":"합성","body":"처음","b\\u006fdy":"나중"}]}',
  ])
    await expect(
      readHelpdeskJson(request(body), ["confirmed", "question", "clauses"], 1000),
    ).rejects.toThrow("입력 내용을 확인하세요.");
  expect(
    await readHelpdeskJson(
      request('{"clauses":[{"name":"가","body":"값"},{"name":"나","body":"값"}]}'),
      ["clauses"],
      1000,
    ),
  ).toEqual({
    clauses: [
      { name: "가", body: "값" },
      { name: "나", body: "값" },
    ],
  });
});
test("과도한 JSON 깊이는 내부 오류 없이 거부한다", async () => {
  const body = `{"clauses":${"[".repeat(40)}0${"]".repeat(40)}}`;
  await expect(readHelpdeskJson(request(body), ["clauses"], 1000)).rejects.toThrow(
    "입력 내용을 확인하세요.",
  );
});
