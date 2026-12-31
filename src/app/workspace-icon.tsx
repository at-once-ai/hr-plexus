// 메뉴마다 다른 그림을 쓴다. 앞에서부터 처음 맞는 주소의 그림을 고른다.
const ICONS: [string, string][] = [
  ["/hr/org", "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4"],
  [
    "/hr/employees",
    "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-1a7 7 0 0 1 14 0v1M16 3.500a4 4 0 0 1 0 7.200M19 14.500a6 6 0 0 1 3 5.500v1",
  ],
  ["/hr/changes", "M4 8h15l-4-4M20 16H5l4 4"],
  ["/hr/codes", "M4 4h7v7H4zM4 15h7v5H4zM15 5h6M15 9h6M15 16h6M15 20h6"],
  ["/hris", "M3 5h18v14H3zM9 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 16a3 3 0 0 1 6 0M15 9h3M15 13h3"],
  ["/ats", "M3 8h18v12H3zM8 8V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v3M3 13h18"],
  ["/attendance", "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2"],
  ["/modules/payroll", "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM7 9l2.5 7L12 9l2.5 7L17 9M6.5 12h11"],
  ["/helpdesk", "M21 11a8 8 0 0 1-8 8H5l-3 3V11a9 9 0 0 1 9-9h2a8 8 0 0 1 8 9ZM7 9h10M7 13h6"],
  ["/modules/performance", "M4 20h16M6 16v-4M11 16V8M16 16V4"],
  ["/modules/lms", "M2 9l10-5 10 5-10 5zM6 11.500V16c0 1.5 3 3 6 3s6-1.5 6-3v-4.500M22 9v6"],
  ["/econtract", "M14 3H6v18h12V7zM14 3v4h4M9 17c1-3 2-3 2.5-1s1.5 1 3.5-1"],
  ["/business-contracts", "M3 21V7l8-4v18M11 9h10v12H3M15 13h2M15 17h2M6 10h2M6 14h2"],
  ["/modules/groupware", "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13v7M13 16.500h7"],
  ["/interviews", "M8 4h8v3H8zM8 5H5v16h14V5h-3M9 14l2 2 4-4"],
  ["/migration/history", "M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2"],
  ["/migration/result", "M4 4h16v16H4zM8 12l3 3 5-6"],
  ["/migration", "M12 15V3M8 7l4-4 4 4M4 14v6h16v-6"],
  ["/settings/accounts", "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21v-1a8 8 0 0 1 16 0v1"],
  ["/settings/company", "M4 21V4h10v17M14 9h6v12H2M8 8h2M8 12h2M8 16h2"],
  ["/settings/audit", "M5 3h14v18H5zM9 8h6M9 12h6M9 16h3"],
  ["/settings/deliveries", "M3 12h5l2-6 4 12 2-6h5"],
  ["/settings/record-cards", "M4 5h3v3H4zM10 6.5h10M4 11h3v3H4zM10 12.5h10M4 17h3v3H4zM10 18.5h10"],
  ["/settings/subscription", "M3 6h18v12H3zM3 10h18M7 15h4"],
  [
    "/settings",
    "M4 7h10M18 7h2M4 17h2M10 17h10M16 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  ],
  [
    "/support",
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9.5 9a2.5 2.5 0 0 1 5 0c0 1.8-2.5 2-2.5 4M12 17h.01",
  ],
  ["/", "M3 11l9-8 9 8v10h-6v-7H9v7H3z"],
];

export function WorkspaceIcon({ href }: { href: string }) {
  const path = ICONS.find(([start]) => href.startsWith(start))?.[1] ?? "";
  return (
    <svg
      className="workspace-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
