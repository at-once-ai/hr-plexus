"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { LIMITS, tooLong } from "@/lib/input";
import { AuthError, withSession } from "@/modules/auth";
import {
  addConcurrent,
  addHire,
  addOrgClose,
  addOrgCreate,
  addOrgUpdate,
  addPersonnelAction,
  type CodeKind,
  CoreHrError,
  cancelChange,
  closeCode,
  confirmChange,
  correctEmpFact,
  correctEmployee,
  createChange,
  createCode,
  endConcurrent,
  findEmployeeByEmpNo,
  rejectChange,
  removeChangeEmployee,
  removeChangeOrg,
} from "@/modules/core-hr";
import { requireSession } from "../../session";
import type { SettingsState } from "../settings/actions";

// 인사 기본 화면의 서버 처리(1-2). 권한·범위·규칙 검사는 Core HR 기능이 다시 한다.
// 상태 변경은 서버 액션으로만 한다(출처 확인, PRD 14.4-13).

export type HrState = SettingsState;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class InputError extends Error {}

function failed(error: unknown): HrState {
  if (error instanceof CoreHrError || error instanceof AuthError || error instanceof InputError) {
    return { error: error.message };
  }
  console.error("인사 기본 처리 실패", error);
  return { error: "처리하지 못했습니다. 잠시 뒤 다시 시도하세요." };
}

async function asUser<T>(fn: (tx: Tx) => Promise<T>) {
  const session = await requireSession();
  return withSession(getDb(), session, fn);
}

function text(form: FormData, name: string, max: number = LIMITS.name) {
  const value = String(form.get(name) ?? "").trim();
  if (tooLong(value, max)) throw new InputError("입력이 너무 깁니다.");
  return value;
}

function id(form: FormData, name: string, label: string) {
  const value = text(form, name, 36);
  if (!UUID.test(value)) throw new InputError(`${label}을(를) 고르세요.`);
  return value;
}

function optionalId(form: FormData, name: string) {
  const value = text(form, name, 36);
  return UUID.test(value) ? value : undefined;
}

function date(form: FormData, name: string, label: string) {
  const value = text(form, name, 10);
  if (!DATE.test(value)) throw new InputError(`${label}을(를) 2026-11-01 같은 날짜로 입력하세요.`);
  return value;
}

// "사번 이름" 또는 사번으로 사원을 찾는다(범위 밖이면 찾지 못함)
async function employeeOf(tx: Tx, form: FormData) {
  const raw = text(form, "employee", LIMITS.code + LIMITS.name + 1);
  if (!raw) throw new InputError("사원을 고르세요.");
  const empNo = raw.split(/\s+/)[0];
  const found = await findEmployeeByEmpNo(tx, empNo);
  if (!found) throw new InputError(`사번 ${empNo}인 사원을 찾을 수 없습니다(권한 범위 확인).`);
  return found.id;
}

const done = (changeId: string, ok: string): HrState => {
  revalidatePath(`/hr/changes/${changeId}`);
  revalidatePath("/hr/changes");
  return { ok };
};

// 새 건 만들기 → 상세로 이동
export async function createChangeAction(_: HrState, form: FormData): Promise<HrState> {
  let changeId: string;
  try {
    const kind = text(form, "kind", 10);
    if (!["hire", "personnel", "org", "batch"].includes(kind)) {
      throw new InputError("건 종류를 고르세요.");
    }
    const effectiveDate = date(form, "effectiveDate", "효력일");
    const title = text(form, "title") || undefined;
    changeId = await asUser((tx) =>
      createChange(tx, {
        kind: kind as "hire" | "personnel" | "org" | "batch",
        effectiveDate,
        title,
      }),
    );
  } catch (error) {
    return failed(error);
  }
  redirect(`/hr/changes/${changeId}`);
}

// 건에 줄 넣기. line 값으로 종류를 나눈다.
export async function addLineAction(_: HrState, form: FormData): Promise<HrState> {
  try {
    const changeId = id(form, "changeId", "건");
    const line = text(form, "line", 20);
    const code = (name: string) => optionalId(form, name);
    switch (line) {
      case "hire": {
        const name = text(form, "name");
        if (!name) throw new InputError("이름을 입력하세요.");
        await asUser((tx) =>
          addHire(tx, changeId, {
            name,
            empNo: text(form, "empNo", LIMITS.code) || undefined,
            orgId: id(form, "orgId", "소속 조직"),
            gradeId: code("gradeId"),
            positionId: code("positionId"),
            dutyId: code("dutyId"),
            employmentTypeId: code("employmentTypeId"),
            jobId: code("jobId"),
          }),
        );
        return done(changeId, `${name} 입사 줄을 넣었습니다.`);
      }
      case "personnel": {
        // 바꾸지 않는 항목은 비워 둔다. 직책 "해제"는 none
        const duty = text(form, "dutyId", 36);
        const action = {
          orgId: code("orgId"),
          gradeId: code("gradeId"),
          positionId: code("positionId"),
          employmentTypeId: code("employmentTypeId"),
          jobId: code("jobId"),
          ...(duty === "none" ? { dutyId: null } : UUID.test(duty) ? { dutyId: duty } : {}),
        };
        if (Object.values(action).every((v) => v === undefined)) {
          throw new InputError("바꿀 항목을 하나 이상 고르세요.");
        }
        await asUser(async (tx) =>
          addPersonnelAction(tx, changeId, await employeeOf(tx, form), action),
        );
        return done(changeId, "발령 줄을 넣었습니다.");
      }
      case "leave": {
        const leaveEndDate = date(form, "leaveEndDate", "휴직 마지막 날");
        await asUser(async (tx) =>
          addPersonnelAction(tx, changeId, await employeeOf(tx, form), {
            status: "leave",
            leaveEndDate,
          }),
        );
        return done(changeId, "휴직 줄을 넣었습니다.");
      }
      case "return":
        await asUser(async (tx) =>
          addPersonnelAction(tx, changeId, await employeeOf(tx, form), { status: "active" }),
        );
        return done(changeId, "복직 줄을 넣었습니다.");
      case "terminate":
        await asUser(async (tx) =>
          addPersonnelAction(tx, changeId, await employeeOf(tx, form), { status: "terminated" }),
        );
        return done(changeId, "퇴사 줄을 넣었습니다.");
      case "concurrent": {
        const orgId = id(form, "orgId", "겸직 조직");
        const endDate = text(form, "endDate", 10);
        await asUser(async (tx) =>
          addConcurrent(tx, changeId, await employeeOf(tx, form), {
            orgId,
            dutyId: code("dutyId"),
            endDate: DATE.test(endDate) ? endDate : undefined,
          }),
        );
        return done(changeId, "겸직 줄을 넣었습니다.");
      }
      case "concurrent-end": {
        const orgId = id(form, "orgId", "겸직 조직");
        await asUser(async (tx) => endConcurrent(tx, changeId, await employeeOf(tx, form), orgId));
        return done(changeId, "겸직 끝 줄을 넣었습니다.");
      }
      case "org-create": {
        const name = text(form, "name");
        if (!name) throw new InputError("조직 이름을 입력하세요.");
        await asUser((tx) =>
          addOrgCreate(tx, changeId, {
            name,
            code: text(form, "code", LIMITS.code) || undefined,
            parentId: code("parentId"),
            unitId: code("unitId"),
            kind: text(form, "kind", 10) === "temporary" ? "temporary" : "regular",
          }),
        );
        return done(changeId, `${name} 신설 줄을 넣었습니다.`);
      }
      case "org-update":
        await asUser((tx) =>
          addOrgUpdate(tx, changeId, id(form, "orgId", "조직"), {
            name: text(form, "name") || undefined,
            parentId: code("parentId"),
            unitId: code("unitId"),
          }),
        );
        return done(changeId, "조직 변경 줄을 넣었습니다.");
      case "org-close":
        await asUser((tx) => addOrgClose(tx, changeId, id(form, "orgId", "조직")));
        return done(changeId, "조직 폐지 줄을 넣었습니다.");
      default:
        return { error: "알 수 없는 요청입니다." };
    }
  } catch (error) {
    return failed(error);
  }
}

export async function removeLineAction(_: HrState, form: FormData): Promise<HrState> {
  try {
    const changeId = id(form, "changeId", "건");
    const employeeId = optionalId(form, "employeeId");
    const orgId = optionalId(form, "orgId");
    if (employeeId) await asUser((tx) => removeChangeEmployee(tx, changeId, employeeId));
    else if (orgId) await asUser((tx) => removeChangeOrg(tx, changeId, orgId));
    else return { error: "뺄 줄을 고르세요." };
    return done(changeId, "줄을 뺐습니다.");
  } catch (error) {
    return failed(error);
  }
}

// 확정·반려·취소
export async function decideAction(_: HrState, form: FormData): Promise<HrState> {
  try {
    const changeId = id(form, "changeId", "건");
    const op = text(form, "op", 10);
    if (op === "confirm") {
      await asUser((tx) => confirmChange(tx, changeId));
      return done(changeId, "확정했습니다. 효력일부터 조회에 반영됩니다.");
    }
    if (op === "reject") {
      await asUser((tx) => rejectChange(tx, changeId));
      return done(changeId, "반려했습니다.");
    }
    if (op === "cancel") {
      await asUser((tx) => cancelChange(tx, changeId));
      return done(changeId, "취소했습니다.");
    }
    return { error: "알 수 없는 요청입니다." };
  } catch (error) {
    return failed(error);
  }
}

// 정정(사유 필수, PRD 14.4-3)
export async function correctFactAction(_: HrState, form: FormData): Promise<HrState> {
  try {
    const factId = id(form, "factId", "이력");
    const employeeId = id(form, "employeeId", "사원");
    const reason = text(form, "reason", LIMITS.text);
    const values: { orgId?: string; codeId?: string; effectiveFrom?: string } = {};
    const orgId = optionalId(form, "orgId");
    const codeId = optionalId(form, "codeId");
    const from = text(form, "effectiveFrom", 10);
    if (orgId) values.orgId = orgId;
    if (codeId) values.codeId = codeId;
    if (DATE.test(from)) values.effectiveFrom = from;
    if (Object.keys(values).length === 0) throw new InputError("바꿀 값을 고르세요.");
    await asUser((tx) => correctEmpFact(tx, factId, values, { reason }));
    revalidatePath(`/hr/employees/${employeeId}`);
    return { ok: "정정했습니다." };
  } catch (error) {
    return failed(error);
  }
}

export async function correctEmployeeAction(_: HrState, form: FormData): Promise<HrState> {
  try {
    const employeeId = id(form, "employeeId", "사원");
    const reason = text(form, "reason", LIMITS.text);
    const name = text(form, "name") || undefined;
    const empNo = text(form, "empNo", LIMITS.code) || undefined;
    if (!name && !empNo) throw new InputError("바꿀 이름이나 사번을 입력하세요.");
    await asUser((tx) => correctEmployee(tx, employeeId, { name, empNo }, { reason }));
    revalidatePath(`/hr/employees/${employeeId}`);
    return { ok: "정정했습니다." };
  } catch (error) {
    return failed(error);
  }
}

const CODE_KINDS = ["org_unit", "grade", "position", "duty", "employment_type", "job"];

export async function codeAction(_: HrState, form: FormData): Promise<HrState> {
  try {
    const op = text(form, "op", 10);
    if (op === "create") {
      const kind = text(form, "kind", 20);
      if (!CODE_KINDS.includes(kind)) throw new InputError("코드 종류를 고르세요.");
      const name = text(form, "name");
      if (!name) throw new InputError("이름을 입력하세요.");
      await asUser((tx) =>
        createCode(tx, {
          kind: kind as CodeKind,
          name,
          code: text(form, "code", LIMITS.code) || undefined,
          isLeader: kind === "duty" && form.get("isLeader") === "on",
        }),
      );
      revalidatePath("/hr/codes");
      return { ok: `${name}을(를) 추가했습니다.` };
    }
    if (op === "close") {
      const codeId = id(form, "codeId", "코드");
      const lastDay = date(form, "lastDay", "마지막 사용일");
      await asUser((tx) => closeCode(tx, codeId, lastDay));
      revalidatePath("/hr/codes");
      return { ok: "폐지일을 정했습니다." };
    }
    return { error: "알 수 없는 요청입니다." };
  } catch (error) {
    return failed(error);
  }
}
