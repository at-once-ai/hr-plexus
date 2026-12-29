import { cache } from "react";
import { getDb } from "@/db/client";
import { myInterviewCount } from "@/modules/ats";
import { hasPermission, myEmployeeId, myRoles, type RoleName, withSession } from "@/modules/auth";
import { getTenant, hasCoreHrData, pendingChangeCount } from "@/modules/core-hr";
import { contractAccess } from "@/modules/econtract";
import { type ModuleCode, moduleLabel, subscribedModules } from "@/modules/subscription";
import { requireSession } from "../session";

// 공통 화면 틀에 필요한 값(PRD 14.4-10 1단계 화면, 1-1). 한 요청 안에서는 한 번만 읽는다.

export const ROLE_NAMES: Record<RoleName, string> = {
  member: "구성원",
  leader: "리더",
  interviewer: "면접관",
  hr: "HR 담당자",
  executive: "경영진",
  sysadmin: "시스템 관리자",
};

// 업무 모듈 화면 주소. 아직 화면이 없는 모듈은 "준비 중" 안내로 간다.
const MODULE_PAGES: Partial<Record<ModuleCode, string>> = {
  hris: "/hris",
  ats: "/ats",
  attendance: "/attendance",
  hr_ops: "/helpdesk",
  econtract: "/econtract",
};
export const moduleHref = (module: ModuleCode) => MODULE_PAGES[module] ?? `/modules/${module}`;

export const loadShell = cache(async () => {
  const session = await requireSession();
  const data = await withSession(getDb(), session, async (tx) => {
    const roles = await myRoles(tx);
    const tenant = await getTenant(tx);
    const modules = await subscribedModules(tx);
    const hrAll = await hasPermission(tx, "hr.all");
    const hr = roles.includes("hr");
    const employeeId = await myEmployeeId(tx);
    const business = modules.includes("econtract") ? await contractAccess.mine(tx) : null;
    const interviews = await myInterviewCount(tx);
    const pending = hr ? await pendingChangeCount(tx) : 0;
    const admin = roles.includes("sysadmin");
    // 개통 직후(사원·조직 없음) 안내는 시스템 관리자에게만
    const fresh = admin ? !(await hasCoreHrData(tx)) : false;
    return {
      roles,
      tenantName: tenant.name,
      timezone: tenant.timezone,
      modules,
      hrAll,
      hr,
      // 업무 계약 권한(작성자·관리자). 역할과 따로 준다.
      business,
      employeeId,
      // 면접관으로 배정된 지원자 수와 아직 내지 않은 평가 수
      interviews,
      pending,
      // 사원 목록을 볼 수 있는 역할(구성원은 "내 정보"만)
      seesPeople: hr || roles.includes("leader") || roles.includes("executive"),
      admin,
      fresh,
    };
  });
  return {
    session,
    ...data,
    // 채용은 HR 담당자와 경영진만 쓴다(PRD 5.2 R2). 화면과 DB가 권한을 다시 확인한다.
    menuModules: data.modules
      .filter((m) => m !== "ats" || data.hr || data.roles.includes("executive"))
      .map((m) => ({
        code: m,
        label: m === "hr_ops" ? "HR 헬프데스크" : m === "ats" ? "채용" : moduleLabel(m),
        href: moduleHref(m),
      })),
  };
});

// 고객사 시간대 기준 "2026-11-01 09:30"
export function formatAt(at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}
