import { describe, expect, it } from "vitest";
import { syntheticContractTerms } from "@/test/econtract-fixture";
import { contractTerms, expectedRevision, nextRevision } from "./terms";

describe("고정 근로계약 필수조건", () => {
  it("무기한/기간제·임금 명시 확인·원문을 보존한다", () => {
    const terms = syntheticContractTerms();
    expect(contractTerms(terms)).toEqual(terms);
    expect(contractTerms({ ...terms, endDate: "2027-10-31" }).endDate).toBe("2027-10-31");
    expect(contractTerms({ ...terms, duties: "<script>합성 입력</script>" }).duties).toContain(
      "<script>",
    );
  });
  it.each([null, [], "text", {}, { extra: "unsupported" }])(
    "불완전한 입력을 거부한다: %j",
    (input) => {
      expect(() => contractTerms(input)).toThrow();
    },
  );
  it.each([
    "employerAddress",
    "employerRepresentative",
    "employeeAddress",
    "workplace",
    "duties",
    "workingHours",
    "restHours",
    "holidays",
    "annualLeave",
    "wageBreakdown",
    "paymentTerms",
  ])("%s 누락·초과·제어문자는 저장하지 않는다", (key) => {
    for (const value of ["", "  ", "x".repeat(2001), "value\0"])
      expect(() => contractTerms({ ...syntheticContractTerms(), [key]: value })).toThrow();
  });
  it.each([
    { startDate: "2026-02-30" },
    { startDate: "0000-01-01" },
    { endDate: "bad" },
    { endDate: "2026-10-31" },
    { endDate: undefined },
    { monthlyWage: "3000000" },
    { monthlyWage: 0 },
    { monthlyWage: -1 },
    { monthlyWage: 1.5 },
    { monthlyWage: 1_000_000_000_001 },
    { monthlyWage: Number.NaN },
    { wageConfirmed: false },
    { wageConfirmed: "true" },
    { status: "completed" },
  ])("잘못된 날짜/기간/금액/확인/지원외 필드 거부: %j", (patch) => {
    expect(() => contractTerms({ ...syntheticContractTerms(), ...patch })).toThrow();
  });
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    "잘못된 기대 판 %s 거부",
    (number) => {
      expect(() => expectedRevision(number)).toThrow();
    },
  );
  it("최대 판도 조회/취소용 검증은 허용하고 새 판 생성만 제한한다", () => {
    expect(() => expectedRevision(2_147_483_647)).not.toThrow();
    expect(nextRevision(2_147_483_646)).toBe(2_147_483_647);
    expect(() => nextRevision(2_147_483_647)).toThrow("한도");
  });
});
