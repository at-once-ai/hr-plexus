import type { BenefitIcon } from "@/modules/ats/client";

// 복지 아이콘(K2). 24x24 칸에 선으로만 그린다. 화면은 svg로, 잡포털용 HTML은 /api/careers/icon의 PNG로 쓴다.
export const BENEFIT_ICONS: Record<BenefitIcon, string> = {
  remote: "M3 11 12 4l9 7M5 10v10h14V10M9 20v-5h6v5",
  flexible: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l4 2",
  leave: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9 15l2 2 4-4",
  tenure: "M12 14a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM9 13l-2 8 5-3 5 3-2-8",
  parental:
    "M12 7a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM7 21v-6a5 5 0 0 1 10 0v6M12 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  childcare: "M4 20V10l8-6 8 6v10zM9 13h.01M15 13h.01M9 16c2 1.5 4 1.5 6 0",
  birthday: "M4 20h16v-8H4zM4 15c3 2 5-2 8 0s5-2 8 0M12 12V8M12 5V4",
  family: "M12 20S4 15 4 9a4 4 0 0 1 8-1 4 4 0 0 1 8 1c0 6-8 11-8 11Z",
  holiday: "M4 9h16v4H4zM6 13v7h12v-7M12 9v11M12 9C8 9 7 4 10 4s2 5 2 5 0-5 2-5 2 5-2 5",
  award: "M7 4h10v5a5 5 0 0 1-10 0zM7 6H4c0 3 1 5 3 5M17 6h3c0 3-1 5-3 5M12 14v4M8 20h8",
  incentive: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 9l2 6 2-6 2 6 2-6M7 12h10",
  stock: "M4 20h16M4 16l5-5 4 3 7-8M15 6h5v5",
  checkup: "M6 4h12v17H6zM9 2h6v4H9zM9 14h2l1-3 1.5 5 1-2H16",
  medical: "M4 7h16v13H4zM9 7V4h6v3M12 10.5v6M9 13.5h6",
  insurance: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  housing: "M5 21V4h9v17M14 10h5v11M3 21h18M8 8h3M8 12h3M8 16h3",
  meal: "M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 21V3c-3 1-4 5-4 9h4",
  snack: "M5 9h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5zM17 10h2a2 2 0 0 1 0 5h-2M9 3v3M13 3v3",
  lounge: "M5 11V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M3 11h3v4h12v-4h3v7H3zM6 18v2M18 18v2",
  resort: "M12 21V11M4 11a8 8 0 0 1 16 0zM7 21h10M12 3V2",
  commute: "M5 4h14v13H5zM5 11h14M8 14h.01M16 14h.01M7 17v3M17 17v3",
  parking: "M4 4h16v16H4zM10 17V7h3a3 3 0 0 1 0 6h-3",
  education: "M2 9l10-5 10 5-10 5zM6 11v5c3 3 9 3 12 0v-5M22 9v6",
  growth: "M12 21v-9M12 12c0-4-3-6-7-6 0 4 3 6 7 6ZM12 15c0-4 3-6 7-6 0 4-3 6-7 6Z",
  books: "M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1ZM12 6v14",
  equipment: "M5 5h14v10H5zM3 19h18M9 15v4M15 15v4",
  discount: "M3 12V4h8l10 10-8 8zM7.5 8h.01",
  custom: "M12 3l2.7 5.8 6.300.7-4.7 4.3 1.3 6.2-5.6-3.2L6.4 20l1.3-6.2L3 9.5l6.3-.7z",
};
