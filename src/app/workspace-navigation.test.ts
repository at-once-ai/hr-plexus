import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ path: "/settings/accounts" }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path }));

import { Nav } from "./(app)/nav";
import { WorkspaceRouteTabs } from "./workspace-ui";

beforeEach(() => {
  mocks.path = "/settings/accounts";
});

const navigationGroups = [
  {
    label: "워크스페이스",
    links: [
      { href: "/", label: "홈" },
      { href: "/helpdesk", label: "HR 헬프데스크" },
    ],
  },
  { label: "인사 기본", links: [{ href: "/hr/org", label: "조직도" }] },
  {
    label: "데이터 이관",
    collapsible: true,
    links: [
      { href: "/migration", label: "데이터 이관" },
      { href: "/migration/result", label: "이관 결과 확인" },
    ],
  },
  {
    label: "설정",
    collapsible: true,
    links: [
      { href: "/settings", label: "설정 개요" },
      { href: "/settings/accounts", label: "계정·역할" },
    ],
  },
];

function navigationAt(path: string) {
  mocks.path = path;
  return renderToStaticMarkup(
    createElement(Nav, { tenantName: "시험 회사", groups: navigationGroups }),
  );
}

test.each(["/", "/helpdesk", "/hr/org", "/settings-other", "/migration-other"])(
  "일반 경로 %s 에서 보조 그룹은 닫혀 있고 업무 그룹은 상시 표시한다",
  (path) => {
    const html = navigationAt(path);
    expect(html.match(/<details\b/g)).toHaveLength(2);
    expect(html).not.toMatch(/<details[^>]*\bopen(?:=|>)/);
    expect(html).toContain('<p class="menu-label">워크스페이스</p>');
    expect(html).toContain('<p class="menu-label">인사 기본</p>');
    expect(html).toContain('href="/helpdesk"');
    expect(html.match(/<summary\b/g)).toHaveLength(2);
  },
);

test.each([
  "/settings",
  "/settings/accounts",
  "/settings/accounts/id",
  "/migration",
  "/migration/result",
])("현재 경로 %s 의 그룹만 펼치고 현재링크는 하나만 선택한다", (path) => {
  const html = navigationAt(path);
  const expanded = html.match(/<details[^>]*\bopen=""[^>]*>[\s\S]*?<\/details>/g);
  expect(expanded).toHaveLength(1);
  expect(expanded?.[0]).toContain(
    path.startsWith("/settings") ? ">설정</summary>" : ">데이터 이관</summary>",
  );
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
});

test("서버가 전달하지 않은 그룹·권한 링크는 만들지 않고 빈 그룹도 생략한다", () => {
  mocks.path = "/";
  const html = renderToStaticMarkup(
    createElement(Nav, {
      tenantName: "시험 회사",
      groups: [
        navigationGroups[0],
        navigationGroups[1],
        { label: "빈 보조 그룹", links: [], collapsible: true },
      ],
    }),
  );
  expect(html).not.toContain("<details");
  expect(html).not.toContain("빈 보조 그룹");
  expect(html).not.toContain('href="/settings');
  expect(html).not.toContain('href="/migration');
});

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
