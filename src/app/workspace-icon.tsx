export function WorkspaceIcon({ href }: { href: string }) {
  const path =
    href === "/"
      ? "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"
      : href.includes("org")
        ? "M8 2h8v5H8zM2 17h7v5H2zM15 17h7v5h-7zM12 7v5M5.5 17v-5h13v5"
        : href.includes("helpdesk")
          ? "M21 11a8 8 0 0 1-8 8H5l-3 3V11a9 9 0 0 1 9-9h2a8 8 0 0 1 8 9ZM7 9h10M7 13h6"
          : href.includes("support")
            ? "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9.5 9a2.5 2.5 0 0 1 5 0c0 1.8-2.5 2-2.5 4M12 17h.01"
            : href.includes("employees") || href.includes("accounts")
              ? "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 22v-3a8 8 0 0 1 16 0v3"
              : "M14 2H5v20h14V7l-5-5ZM14 2v6h5M8 12h8M8 16h6";
  return (
    <svg
      className="workspace-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
