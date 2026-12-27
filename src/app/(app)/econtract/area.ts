import type { Area } from "@/modules/econtract/client";
import type { loadShell } from "../shell";

type Shell = Awaited<ReturnType<typeof loadShell>>;
// 두 구역의 화면을 여는 조건. 내용을 볼 수 있는지는 DB가 다시 확인한다(X7).
export const mayUse = (shell: Shell, area: Area) =>
  shell.modules.includes("econtract") && (area === "business" ? Boolean(shell.business) : shell.hr);
// 회사 서식을 고치는 사람: 전사 HR, 업무 계약 관리자
export const mayEditTemplates = (shell: Shell, area: Area) =>
  area === "business" ? shell.business === "manager" : shell.hrAll;
