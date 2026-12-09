import { describe, expect, test } from "vitest";
import { isOffsetDateTime } from "./input";

describe("점검 시각 달력 검증", () => {
  test.each([
    "2026-02-30T12:00+09:00",
    "2026-12-09T24:00Z",
    "2026-12-09T10:60Z",
    "2026-12-09T10:00:60Z",
    "2026-12-09T10:00+24:00",
    "2026-12-09T10:00",
  ])("보정되거나 시간대 없는 입력 거부: %s", (value) =>
    expect(isOffsetDateTime(value)).toBe(false),
  );
  test.each(["2028-02-29T12:00+09:00", "2026-12-09T10:00:00Z", "2026-12-09T10:00-05:30"])(
    "유효한 달력·시간대 허용: %s",
    (value) => expect(isOffsetDateTime(value)).toBe(true),
  );
});
