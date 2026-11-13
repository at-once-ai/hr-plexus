import { describe, expect, it } from "vitest";
import { isPrintDate, printHeadcount, printPaper } from "./options";

describe("조직도 출력 입력 검증", () => {
  it("실제 존재하는 날짜와 윤년만 허용한다", () => {
    for (const date of ["2026-11-13", "2024-02-29", "2000-02-29", "0001-01-01", "9999-12-31"]) {
      expect(isPrintDate(date), date).toBe(true);
    }
    for (const date of [
      "2026-02-30",
      "2026-02-29",
      "1900-02-29",
      "2026-04-31",
      "2026-13-01",
      "2026-00-01",
      "2026-01-00",
      "0000-01-01",
    ]) {
      expect(isPrintDate(date), date).toBe(false);
    }
  });

  it("형식이 틀리거나 중복된 날짜 입력을 거부한다", () => {
    for (const value of [
      undefined,
      null,
      "",
      "bad",
      "2026-1-1",
      "2026/01/01",
      "2026-11-13T00:00:00Z",
      "2026-11-13 ",
      ["2026-11-13"],
      "x".repeat(1000),
    ]) {
      expect(isPrintDate(value)).toBe(false);
    }
  });

  it("정해진 네 용지만 허용하고 객체 원형의 키는 기본 용지로 돌린다", () => {
    for (const paper of ["a4l", "a4p", "a3l", "a3p"]) {
      expect(printPaper(paper)).toBe(paper);
    }
    for (const value of [
      undefined,
      null,
      "",
      "A4",
      "constructor",
      "toString",
      "__proto__",
      ["a3p"],
      "x".repeat(1000),
    ]) {
      expect(printPaper(value)).toBe("a4l");
    }
  });

  it("범위 밖 인원은 전사 공개 집계가 있어도 출력하지 않는다", () => {
    expect(printHeadcount(50, 2, true)).toBe("인원 비공개");
    expect(printHeadcount(0, 0, true)).toBe("인원 비공개");
    expect(printHeadcount(null, null, false)).toBe("인원 비공개");
    expect(printHeadcount(50, 2, false)).toBe("50명 · 휴직 2");
    expect(printHeadcount(0, 0, false)).toBe("0명");
  });
});
