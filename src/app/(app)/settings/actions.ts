"use server";

import { revalidatePath } from "next/cache";
import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { hasOption, LIMITS, tooLong } from "@/lib/input";
import {
  AuthError,
  assignRole,
  createInvitedUser,
  disableUser,
  dispatchAccountLink,
  enableUser,
  listEmployeesForAccounts,
  prepareAccountEmail,
  removeRole,
  resetSecondFactor,
  setDirectoryPublic,
  unlockUser,
  withSession,
} from "@/modules/auth";
import { contractAccess } from "@/modules/econtract";
import { ACCESS_LEVELS } from "@/modules/econtract/client";
import { redeliver } from "@/modules/events";
import { requireSession } from "../../session";

// 설정 화면의 서버 처리(1-1). 권한 확인은 각 기능이 다시 한다(시스템 관리자가 아니면 거부·기록).
// 상태 변경은 서버 액션으로만 한다(출처 확인, PRD 14.4-13).

export type SettingsState = { error: string } | { ok: string; email?: string } | null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ["hr", "executive", "sysadmin", "interviewer"] as const;
type Role = (typeof ROLES)[number];

// 업무 오류는 그대로 보여 주고, 그 밖의 오류는 내부 내용을 숨긴다(PRD 14.4-13)
function failed(error: unknown): SettingsState {
  if (error instanceof AuthError) return { error: error.message };
  console.error("설정 처리 실패", error);
  return { error: "처리하지 못했습니다. 잠시 뒤 다시 시도하세요." };
}

async function asAdmin<T>(fn: (tx: Tx) => Promise<T>) {
  const session = await requireSession();
  return withSession(getDb(), session, fn);
}

function text(form: FormData, name: string, max: number) {
  const value = String(form.get(name) ?? "").trim();
  if (tooLong(value, max)) throw new AuthError("INPUT_TOO_LONG", "입력이 너무 깁니다.");
  return value;
}

function userIdOf(form: FormData) {
  const id = text(form, "userId", 36);
  if (!UUID.test(id)) throw new AuthError("USER_NOT_FOUND", "계정을 찾을 수 없습니다.");
  return id;
}

export async function createAccountAction(
  _: SettingsState,
  form: FormData,
): Promise<SettingsState> {
  try {
    const email = text(form, "email", LIMITS.email);
    // 사원 연결: "사번 이름" 또는 사번. 비우면 사원 연결 없는 계정
    const employee = text(form, "employee", LIMITS.code + LIMITS.name + 1);
    const result = await asAdmin(async (tx) => {
      let employeeId: string | undefined;
      if (employee) {
        const empNo = employee.split(/\s+/)[0];
        const found = (await listEmployeesForAccounts(tx)).find((e) => e.empNo === empNo);
        if (!found) throw new AuthError("EMPLOYEE_NOT_FOUND", `사번 ${empNo}인 사원이 없습니다.`);
        employeeId = found.employeeId;
      }
      return createInvitedUser(tx, { email, employeeId });
    });
    let delivery: "sent" | "mocked";
    try {
      delivery = await dispatchAccountLink({
        email: result.email,
        token: result.token,
        purpose: "invite",
      });
    } catch {
      revalidatePath("/settings/accounts");
      return {
        ok: "계정은 만들었지만 초대 메일을 보내지 못했습니다. 계정 상세에서 다시 보내세요.",
        email,
      };
    }
    revalidatePath("/settings/accounts");
    return {
      ok:
        delivery === "mocked"
          ? "계정을 만들었습니다. 개발용 mock 모드라 실제 메일은 보내지 않았습니다."
          : "계정을 만들고 초대 메일을 보냈습니다.",
      email: result.email,
    };
  } catch (error) {
    return failed(error);
  }
}

export async function assignRoleAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    const userId = userIdOf(form);
    const role = text(form, "role", 20) as Role;
    if (!ROLES.includes(role)) throw new AuthError("INVALID_ROLE", "역할을 고르세요.");
    const scope = text(form, "scope", 10) === "orgs" ? "orgs" : "all";
    const orgIds = form
      .getAll("orgIds")
      .map(String)
      .filter((id) => UUID.test(id))
      .slice(0, 500);
    await asAdmin((tx) => assignRole(tx, userId, { role, scope, orgIds }));
    revalidatePath(`/settings/accounts/${userId}`);
    return { ok: "역할을 주었습니다." };
  } catch (error) {
    return failed(error);
  }
}

export async function removeRoleAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    const userId = userIdOf(form);
    const role = text(form, "role", 20) as Role;
    if (!ROLES.includes(role)) throw new AuthError("INVALID_ROLE", "역할을 고르세요.");
    await asAdmin((tx) => removeRole(tx, userId, role));
    revalidatePath(`/settings/accounts/${userId}`);
    return { ok: "역할을 뺐습니다." };
  } catch (error) {
    return failed(error);
  }
}

// 업무 계약 권한(X8). 역할과 따로 주며, 비우면 거둔다.
export async function businessAccessAction(
  _: SettingsState,
  form: FormData,
): Promise<SettingsState> {
  try {
    const userId = userIdOf(form);
    const level = text(form, "level", 10);
    if (level !== "none" && !hasOption(ACCESS_LEVELS, level))
      throw new AuthError("INVALID_ROLE", "권한을 고르세요.");
    await asAdmin((tx) =>
      level === "none"
        ? contractAccess.revoke(tx, userId)
        : contractAccess.grant(tx, userId, level),
    );
    revalidatePath(`/settings/accounts/${userId}`);
    return {
      ok: level === "none" ? "업무 계약 권한을 거뒀습니다." : "업무 계약 권한을 주었습니다.",
    };
  } catch (error) {
    return failed(error);
  }
}

export async function accountAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    const userId = userIdOf(form);
    const op = text(form, "op", 20);
    let state: SettingsState;
    switch (op) {
      case "unlock":
        await asAdmin((tx) => unlockUser(tx, userId));
        state = { ok: "잠금을 풀었습니다." };
        break;
      case "reset": {
        const prepared = await asAdmin((tx) => prepareAccountEmail(tx, userId, "reset"));
        try {
          const delivery = await dispatchAccountLink(prepared);
          state = {
            ok:
              delivery === "mocked"
                ? "개발용 mock 모드라 실제 메일은 보내지 않았습니다."
                : "비밀번호 재설정 메일을 보냈습니다.",
          };
        } catch {
          state = { error: "메일을 보내지 못했습니다. 잠시 뒤 다시 시도하세요." };
        }
        break;
      }
      case "invite": {
        const prepared = await asAdmin((tx) => prepareAccountEmail(tx, userId, "invite"));
        try {
          const delivery = await dispatchAccountLink(prepared);
          state = {
            ok:
              delivery === "mocked"
                ? "개발용 mock 모드라 실제 메일은 보내지 않았습니다."
                : "초대 메일을 보냈습니다.",
          };
        } catch {
          state = { error: "초대 메일을 보내지 못했습니다. 잠시 뒤 다시 시도하세요." };
        }
        break;
      }
      case "second-factor":
        await asAdmin((tx) => resetSecondFactor(tx, userId));
        state = { ok: "2단계 인증을 초기화했습니다. 다시 로그인해 등록하면 됩니다." };
        break;
      case "disable":
        await asAdmin((tx) => disableUser(tx, userId));
        state = { ok: "사용 중지했습니다." };
        break;
      case "enable":
        await asAdmin((tx) => enableUser(tx, userId));
        state = { ok: "다시 사용하게 했습니다." };
        break;
      default:
        return { error: "알 수 없는 요청입니다." };
    }
    revalidatePath(`/settings/accounts/${userId}`);
    revalidatePath("/settings/accounts");
    return state;
  } catch (error) {
    return failed(error);
  }
}

export async function directoryAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    const value = text(form, "value", 5) === "on";
    await asAdmin((tx) => setDirectoryPublic(tx, value));
    revalidatePath("/settings/company");
    return { ok: value ? "조직도를 전사에 공개했습니다." : "조직도 전사 공개를 껐습니다." };
  } catch (error) {
    return failed(error);
  }
}

export async function redeliverAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    const id = text(form, "deliveryId", 36);
    if (!UUID.test(id)) return { error: "전달 건을 확인하세요." };
    const updated = await asAdmin((tx) => redeliver(tx, id));
    revalidatePath("/settings/deliveries");
    return updated
      ? { ok: "다음 전달 처리에서 다시 보냅니다." }
      : { error: "재전송할 수 없는 건입니다." };
  } catch (error) {
    return failed(error);
  }
}
