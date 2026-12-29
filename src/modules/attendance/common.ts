// 근태 서비스들이 함께 쓰는 입력 검사·권한 확인·사원별 잠금.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { AttendanceError } from "./errors";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function assertCleanText(value: string, label: string, min: number, max: number): string {
  if (hasControlChar(value)) {
    throw new AttendanceError("INVALID_INPUT", `${label}에 제어 문자를 사용할 수 없습니다.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new AttendanceError(
      "INVALID_INPUT",
      `${label}은(는) ${min}~${max}자 이내로 입력해 주세요.`,
    );
  }
  return trimmed;
}

export function dayBefore(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function parsePgErrorCode(error: unknown): string | undefined {
  const err = error as { code?: string; cause?: { code?: string } } | null;
  return err?.code ?? err?.cause?.code;
}

export async function lockAttendanceEmployee(tx: Tx, employeeId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(public.app_tenant_id()::text || ':attendance:' || (${employeeId}::uuid)::text, 0))`,
  );
}

export async function requireAttendanceSubscription(tx: Tx) {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_module_subscribed('attendance', public.app_today()) as ok`,
  );
  if (!res.rows[0]?.ok) {
    throw new AttendanceError(
      "SUBSCRIPTION_REQUIRED",
      "근태·휴가 모듈을 구독 중인 회사만 이용할 수 있습니다.",
    );
  }
}

export async function currentSelfEmployeeId(tx: Tx): Promise<string | null> {
  const res = await tx.execute<{ id: string | null }>(
    sql`select public.app_attendance_self_employee() as id`,
  );
  return res.rows[0]?.id ?? null;
}

export async function isHrForEmployee(tx: Tx, employeeId: string): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_hr(${employeeId}::uuid) as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

export async function isLeaderForEmployee(tx: Tx, employeeId: string): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_leader(${employeeId}::uuid) as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

export async function isEmployedActiveOn(
  tx: Tx,
  employeeId: string,
  ymd: string,
): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_employed(${employeeId}::uuid, ${ymd}::date) as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}
