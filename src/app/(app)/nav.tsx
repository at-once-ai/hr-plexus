"use client";

import { usePathname } from "next/navigation";
import { useRef, useState } from "react";

type Group = { label: string; links: { href: string; label: string }[] };

// 왼쪽 메뉴. 좁은 화면에서는 "메뉴" 단추로 펼친다(PRD 9장 모바일 웹·접근성).
export function Nav({ groups }: { groups: Group[] }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const current = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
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
        {groups.map((g) => (
          <div key={g.label} className="menu-group">
            <p className="menu-label">{g.label}</p>
            <ul>
              {g.links.map((l) => (
                <li key={l.href}>
                  <a
                    href={l.href}
                    aria-current={current(l.href) ? "page" : undefined}
                    onClick={() => setOpen(false)}
                  >
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="sidenav-note">역할과 구독 범위의 메뉴만 표시합니다.</p>
    </nav>
  );
}
