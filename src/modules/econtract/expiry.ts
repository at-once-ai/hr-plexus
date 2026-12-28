import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { isCalendarDate } from "@/lib/input";
import { recordAudit, todayOf } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import type { Area } from "./content";
import {
  EXPIRY_NOTE_MAX,
  type ExpiringContract,
  type ExpiringCounts,
  type ExpiryHistoryRow,
} from "./expiry-view";
import { ContractError, UUID } from "./terms";

const SIZE = 20;

export function parseExpiryNote(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "string")
    throw new ContractError("INPUT", `메모는 ${EXPIRY_NOTE_MAX}자 이내로 입력하세요.`);
  const text = input.trim();
  if (!text) return null;
  if (text.length > EXPIRY_NOTE_MAX || /\p{Cc}/u.test(text.replace(/[\n\r\t]/g, "")))
    throw new ContractError("INPUT", `메모는 ${EXPIRY_NOTE_MAX}자 이내로 입력하세요.`);
  return text;
}

function addDays(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return next.toISOString().slice(0, 10);
}

// 만료·갱신 알림 조회와 처리(E1~E8). 권한은 DB 함수가 다시 확인한다.
export const contractExpiry = {
  async list(tx: Tx, area: Area, page = 1) {
    await requireSubscribed(tx, "econtract");
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      throw new ContractError("INPUT", "쪽 번호를 확인하세요.");
    const result = await tx.execute(
      sql`select id, area, employee_name as "employeeName", emp_no as "empNo", template,
        expires_on as "expiresOn", days_left as "daysLeft", snoozed_count as "snoozedCount",
        last_remind_on as "lastRemindOn", parties_ok as "partiesOk"
        from app_econtract_expiring(${area}, ${SIZE + 1}, ${(page - 1) * SIZE})`,
    );
    const rows = result.rows as ExpiringContract[];
    return { rows: rows.slice(0, SIZE), page, more: rows.length > SIZE };
  },

  async counts(tx: Tx): Promise<ExpiringCounts> {
    await requireSubscribed(tx, "econtract");
    const result = await tx.execute(
      sql`select hr_count as "hrCount", business_count as "businessCount",
        hr_urgent as "hrUrgent", business_urgent as "businessUrgent"
        from app_econtract_expiring_counts()`,
    );
    return (
      (result.rows[0] as ExpiringCounts | undefined) ?? {
        hrCount: 0,
        businessCount: 0,
        hrUrgent: 0,
        businessUrgent: 0,
      }
    );
  },

  async history(tx: Tx, id: string): Promise<ExpiryHistoryRow[]> {
    await requireSubscribed(tx, "econtract");
    if (typeof id !== "string" || !UUID.test(id)) return [];
    const result = await tx.execute(
      sql`select id, action, remind_on as "remindOn", renewed_document_id as "renewedDocumentId",
        note, actor_email as "actorEmail", acted_at as "actedAt"
        from app_econtract_expiry_history(${id}::uuid)`,
    );
    return (result.rows as (Omit<ExpiryHistoryRow, "actedAt"> & { actedAt: string | Date })[]).map(
      (row) => ({
        ...row,
        actedAt: new Date(row.actedAt),
      }),
    );
  },

  async end(tx: Tx, id: string, noteInput?: unknown) {
    await lockTimeline(tx);
    await requireSubscribed(tx, "econtract");
    if (typeof id !== "string" || !UUID.test(id))
      throw new ContractError("NOT_FOUND", "계약을 찾을 수 없거나 사용할 권한이 없습니다.");
    const note = parseExpiryNote(noteInput);
    const actionId = randomUUID();
    await tx.transaction(async (sp) => {
      const saved = await sp.execute(
        sql`select app_econtract_record_expiry(${actionId}::uuid, ${id}::uuid, 'ended', null::date, null::uuid, ${note}) as ok`,
      );
      if (!(saved.rows[0] as { ok: boolean }).ok)
        throw new ContractError("CONFLICT", "이미 만료 처리가 끝났거나 처리할 수 없는 계약입니다.");
      await recordAudit(sp, {
        action: "econtract.expiry.end",
        targetType: "econtract",
        targetId: id,
        detail: { actionId },
      });
    });
    return { id, action: "ended" as const };
  },

  async snooze(tx: Tx, id: string, remindOnInput: unknown, noteInput?: unknown) {
    await lockTimeline(tx);
    await requireSubscribed(tx, "econtract");
    if (typeof id !== "string" || !UUID.test(id))
      throw new ContractError("NOT_FOUND", "계약을 찾을 수 없거나 사용할 권한이 없습니다.");
    if (typeof remindOnInput !== "string" || !isCalendarDate(remindOnInput.trim()))
      throw new ContractError("INPUT", "다시 알릴 날을 올바른 날짜(YYYY-MM-DD)로 고르세요.");
    const remindOn = remindOnInput.trim();
    const today = await todayOf(tx);
    if (remindOn <= today || remindOn > addDays(today, 365))
      throw new ContractError("INPUT", "다시 알릴 날은 내일부터 1년 안에서 고르세요.");
    const note = parseExpiryNote(noteInput);
    const actionId = randomUUID();
    await tx.transaction(async (sp) => {
      const saved = await sp.execute(
        sql`select app_econtract_record_expiry(${actionId}::uuid, ${id}::uuid, 'snoozed', ${remindOn}::date, null::uuid, ${note}) as ok`,
      );
      if (!(saved.rows[0] as { ok: boolean }).ok)
        throw new ContractError("CONFLICT", "이미 만료 처리가 끝났거나 처리할 수 없는 계약입니다.");
      await recordAudit(sp, {
        action: "econtract.expiry.snooze",
        targetType: "econtract",
        targetId: id,
        detail: { actionId, remindOn },
      });
    });
    return { id, action: "snoozed" as const, remindOn };
  },
};
