"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useRef, useState } from "react";

const LINKS = [
  { href: "/operator", label: "고객사" },
  { href: "/operator/announcements", label: "점검·장애 공지" },
  { href: "/operator/audit", label: "감사 기록" },
];

export function OperatorShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  if (pathname === "/operator/login") return children;

  return (
    <div className="operator-shell">
      <a className="skip" href="#operator-content">
        본문으로 건너뛰기
      </a>
      <header className="operator-topbar">
        <Link className="operator-brand" href="/operator">
          HR PLEXUS <span>운영사</span>
        </Link>
      </header>
      <nav
        className="operator-nav"
        aria-label="운영사 메뉴"
        onKeyDown={(event) => {
          if (menuOpen && event.key === "Escape") {
            setMenuOpen(false);
            toggle.current?.focus();
          }
        }}
      >
        <p className="menu-label">운영사 워크스페이스</p>
        <button
          ref={toggle}
          className="secondary operator-menu-toggle"
          type="button"
          aria-expanded={menuOpen}
          aria-controls="operator-nav-links"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? "메뉴 닫기" : "메뉴"}
        </button>
        <div
          id="operator-nav-links"
          className={menuOpen ? "operator-nav-links open" : "operator-nav-links"}
        >
          {LINKS.map((link) => {
            const current =
              link.href === "/operator"
                ? pathname === link.href
                : pathname === link.href || pathname.startsWith(`${link.href}/`);
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={current ? "page" : undefined}
                onClick={() => setMenuOpen(false)}
              >
                {link.label}
              </Link>
            );
          })}
        </div>
      </nav>
      <div className="operator-content" id="operator-content" tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}
