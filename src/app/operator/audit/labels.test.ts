import { expect, test } from "vitest";
import { operatorAuditLabel } from "./labels";

test("보안 감사에서 계정 중지와 복구를 구분한다", () => {
  expect(operatorAuditLabel("operator.command.disable")).toBe("운영사 계정 중지");
  expect(operatorAuditLabel("operator.command.recover")).toBe("운영사 계정 복구");
  expect(operatorAuditLabel("unknown")).toBe("기타 운영사 처리");
});
