"use client";

import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { WorkspaceIcon } from "../workspace-icon";

type Group = {
  label: string;
  links: { href: string; label: string }[];
  collapsible?: boolean;
};

// 왼쪽 메뉴. 좁은 화면에서는 "메뉴" 단추로 펼친다(PRD 9장 모바일 웹·접근성).
export function Nav({ groups, tenantName }: { groups: Group[]; tenantName: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const activeHref = groups
    .flatMap((group) => group.links)
    .filter((link) =>
      link.href === "/"
        ? pathname === "/"
        : pathname === link.href || pathname.startsWith(`${link.href}/`),
    )
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const current = (href: string) => href === activeHref;
  return (
    <nav
      className="sidenav"
      aria-label="주 메뉴"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          setOpen(false);
          toggle.current?.focus();
        }
      }}
    >
      <div className="sidenav-brand">
        <strong>HR PLEXUS</strong>
        <span>인사 통합 플랫폼</span>
      </div>
      <div className="sidenav-workspace">
        <span className="workspace-monogram" aria-hidden="true">
          {tenantName.slice(0, 1)}
        </span>
        <div>
          <strong>{tenantName}</strong>
          <span>워크스페이스</span>
        </div>
      </div>
      <button
        ref={toggle}
        type="button"
        className="secondary menu-toggle"
        aria-expanded={open}
        aria-controls="menu-groups"
        onClick={() => setOpen(!open)}
      >
        {open ? "메뉴 닫기" : "메뉴"}
      </button>
      <div id="menu-groups" className={open ? "menu open" : "menu"}>
        {groups
          .filter((group) => group.links.length > 0)
          .map((g) => {
            const active = g.links.some((link) => current(link.href));
            const items = (
              <ul key={g.label}>
                {g.links.map((l) => (
                  <li key={l.href}>
                    <a
                      href={l.href}
                      aria-current={current(l.href) ? "page" : undefined}
                      onClick={() => setOpen(false)}
                    >
                      <WorkspaceIcon href={l.href} />
                      <span>{l.label}</span>
                    </a>
                  </li>
                ))}
              </ul>
            );
            return g.collapsible ? (
              // 경로 변경 시 새 기본상태를 적용한다. 그 뒤 수동 접기/펼침은 브라우저 기본 동작이다.
              <details
                key={`${g.label}-${pathname}`}
                className="menu-group menu-group-collapsible"
                open={active}
              >
                <summary
                  className={`menu-group-toggle${active ? " menu-group-toggle-current" : ""}`}
                >
                  {g.label}
                </summary>
                {items}
              </details>
            ) : (
              <div key={g.label} className="menu-group">
                <p className="menu-label">{g.label}</p>
                {items}
              </div>
            );
          })}
      </div>
      <p className="sidenav-note">역할과 구독 범위의 메뉴만 표시합니다.</p>
    </nav>
  );
}
