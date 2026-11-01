"use client";

import { usePathname } from "next/navigation";
import { useState } from "react";

type Group = { label: string; links: { href: string; label: string }[] };

// 왼쪽 메뉴. 좁은 화면에서는 "메뉴" 단추로 펼친다(PRD 9장 모바일 웹·접근성).
export function Nav({ groups }: { groups: Group[] }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const current = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav className="sidenav" aria-label="주 메뉴">
      <button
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
    </nav>
  );
}
