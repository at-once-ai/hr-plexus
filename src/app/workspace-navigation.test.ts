import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ path: "/settings/accounts" }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path }));

import { Nav } from "./(app)/nav";
import { WorkspaceRouteTabs } from "./workspace-ui";

test("설정 개요와 하위 설정을 동시에 선택하지 않는다", () => {
  const html = renderToStaticMarkup(
    createElement(Nav, {
      tenantName: "시험 회사",
      groups: [
        {
          label: "설정",
          links: [
            { href: "/settings", label: "설정 개요" },
            { href: "/settings/accounts", label: "계정·역할" },
          ],
        },
      ],
    }),
  );
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toContain('href="/settings/accounts" aria-current="page"');
  expect(html).toContain("시험 회사");
});

test("카드 하위 경로도 한 탭만 선택하며 메뉴를 실제 경로에 연결한다", () => {
  mocks.path = "/hris/certificates/record-id";
  const html = renderToStaticMarkup(
    createElement(WorkspaceRouteTabs, {
      label: "인사기록 메뉴",
      links: [
        { href: "/hris", label: "카드 목록" },
        { href: "/hris/certificates", label: "증명서" },
      ],
    }),
  );
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toContain('href="/hris/certificates" aria-current="page"');
  expect(html).not.toContain("pointer-events:none");
});
