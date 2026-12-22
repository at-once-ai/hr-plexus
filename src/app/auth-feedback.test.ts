import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: null as null | { error: string },
  pending: false,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [mocks.state, "/synthetic-action", mocks.pending],
}));
vi.mock("./actions", () => ({
  loginAction: vi.fn(),
  changePasswordAction: vi.fn(),
  finishEmailLinkAction: vi.fn(),
  requestPasswordResetAction: vi.fn(),
}));

import { PasswordResetForm } from "./email-link-forms";
import { ChangePasswordForm, LoginForm } from "./forms";

beforeEach(() => {
  mocks.state = null;
  mocks.pending = false;
});

test("로그인 일반 오류는 두 입력에 연결하며 특정 입력 오류로 단정하지 않는다", () => {
  mocks.state = { error: "로그인 정보를 확인하세요." };
  const html = renderToStaticMarkup(createElement(LoginForm));
  expect(html.match(/aria-describedby="auth-error"/g)).toHaveLength(2);
  expect(html).toContain('id="auth-error"');
  expect(html).not.toContain("aria-invalid");
});

test("비밀번호 변경의 새 입력과 확인 입력은 모두 규칙·오류에 연결한다", () => {
  mocks.state = { error: "입력 정보를 확인하세요." };
  const html = renderToStaticMarkup(createElement(ChangePasswordForm));
  expect(html.match(/aria-describedby="password-rule auth-error"/g)).toHaveLength(2);
  expect(html).toContain('id="password-rule"');
});

test("인증 대기는 실제 action pending 상태일 때만 잠금과 상태 알림을 제공한다", () => {
  mocks.pending = true;
  const html = renderToStaticMarkup(createElement(LoginForm));
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain("로그인 정보를 확인하고 있습니다.");
  expect(html).toContain("확인 중…");
});

test("메일 요청 피드백은 입력에 연결하고 실제 대기 때만 상태를 알린다", () => {
  mocks.state = { error: "입력 정보를 확인하세요." };
  mocks.pending = true;
  const html = renderToStaticMarkup(createElement(PasswordResetForm));
  expect(html).toContain('aria-describedby="email-feedback"');
  expect(html).toContain('id="email-feedback"');
  expect(html).toContain("재설정 안내 요청을 처리하고 있습니다.");
});
