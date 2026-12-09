import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { OperatorLoginForm } from "./login-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
test("운영사 로그인은 JS 초기화 전에도 비밀번호를 GET URL로 전송하지 않는다", () => {
  const html = renderToStaticMarkup(createElement(OperatorLoginForm));
  expect(html).toContain('method="post"');
  expect(html).not.toContain('method="get"');
});
