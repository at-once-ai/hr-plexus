import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { econtractKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { asSystem, recordAudit, todayOf } from "@/modules/auth";
import { recordEvents } from "@/modules/events";
import { requireSubscribed } from "@/modules/subscription";
import {
  type ConsentCounts,
  type ConsentKindFilter,
  type ConsentState,
  type ConsentStatusRow,
  type ConsentWithdrawalInfo,
  type ConsentWithdrawalResolution,
  type ConsentWithdrawalStatus,
  WITHDRAWAL_NOTE_MAX,
  WITHDRAWAL_REASON_MAX,
} from "./consent-view";
import { type Envelope, seal, unseal } from "./crypto";
import { ContractError, UUID } from "./terms";

const SIZE = 20;
const KINDS = new Set<ConsentKindFilter>(["privacy-consent", "performance-db-consent"]);
const STATES = new Set<ConsentState>([
  "withdrawal_requested",
  "agreed",
  "declined",
  "pending",
  "withdrawn",
]);
const RESOLUTIONS = new Set<ConsentWithdrawalResolution>(["stopped_deleted", "retained_legal"]);

function parseOptionalText(input: unknown, max: number, label: string): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "string")
    throw new ContractError("INPUT", `${label}은(는) ${max}자 이내로 입력하세요.`);
  const text = input.trim();
  if (!text) return null;
  if (text.length > max || /\p{Cc}/u.test(text.replace(/[\n\r\t]/g, "")))
    throw new ContractError("INPUT", `${label}은(는) ${max}자 이내로 입력하세요.`);
  return text;
}

const requestAddress = (tenant: string, withdrawalId: string) => ({
  tenant,
  document: `consent-withdrawal-req:${withdrawalId}`,
  revision: 1,
});
const resolutionAddress = (tenant: string, documentId: string) => ({
  tenant,
  document: `consent-withdrawal-res:${documentId}`,
  revision: 1,
});

async function tenantIdOf(tx: Tx) {
  const result = await tx.execute(sql`select app_tenant_id() as tenant`);
  const tenant = (result.rows[0] as { tenant: string | null } | undefined)?.tenant;
  if (!tenant) throw new ContractError("NOT_FOUND", "권한을 확인하세요.");
  return tenant;
}

// 동의서 현황표(C7), 동의 철회 요청(C8), HR 철회 처리와 타 모듈 이벤트 연동(C9).
export class ContractConsents {
  constructor(private readonly keys: () => RecordKeys = econtractKeys) {}

  async list(
    tx: Tx,
    filter: {
      kind?: ConsentKindFilter;
      state?: ConsentState;
      query?: string;
      page?: number;
    } = {},
  ) {
    await requireSubscribed(tx, "econtract");
    const kind = filter.kind && KINDS.has(filter.kind) ? filter.kind : "";
    const state = filter.state && STATES.has(filter.state) ? filter.state : "";
    const query = typeof filter.query === "string" ? filter.query.trim().slice(0, 100) : "";
    const page = filter.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      throw new ContractError("INPUT", "쪽 번호를 확인하세요.");
    const result = await tx.execute(
      sql`select id, employee_name as "employeeName", emp_no as "empNo", template, state,
        withdrawal_status as "withdrawalStatus", created_on as "createdOn", due_on as "dueOn",
        completed_on as "completedOn",
        requested_withdrawal_at as "requestedWithdrawalAt",
        resolved_withdrawal_at as "resolvedWithdrawalAt"
        from app_econtract_consent_status(${kind}, ${state}, ${query}, ${SIZE + 1}, ${(page - 1) * SIZE})`,
    );
    const rows = (
      result.rows as (Omit<ConsentStatusRow, "requestedWithdrawalAt" | "resolvedWithdrawalAt"> & {
        requestedWithdrawalAt: string | Date | null;
        resolvedWithdrawalAt: string | Date | null;
      })[]
    ).map((row) => ({
      ...row,
      requestedWithdrawalAt: row.requestedWithdrawalAt ? new Date(row.requestedWithdrawalAt) : null,
      resolvedWithdrawalAt: row.resolvedWithdrawalAt ? new Date(row.resolvedWithdrawalAt) : null,
    }));
    return { rows: rows.slice(0, SIZE), page, more: rows.length > SIZE };
  }

  async counts(tx: Tx): Promise<ConsentCounts> {
    await requireSubscribed(tx, "econtract");
    const result = await tx.execute(
      sql`select total, withdrawal_requested as "withdrawalRequested", agreed, declined, pending, withdrawn
        from app_econtract_consent_counts()`,
    );
    return (
      (result.rows[0] as ConsentCounts | undefined) ?? {
        total: 0,
        withdrawalRequested: 0,
        agreed: 0,
        declined: 0,
        pending: 0,
        withdrawn: 0,
      }
    );
  }

  async withdrawal(tx: Tx, id: string): Promise<ConsentWithdrawalInfo | null> {
    await requireSubscribed(tx, "econtract");
    if (typeof id !== "string" || !UUID.test(id)) return null;
    const docId = id.toLowerCase();
    const tenant = await tenantIdOf(tx);
    const result = await tx.execute(
      sql`select id, status, request_sealed as "requestSealed", requested_at as "requestedAt",
        resolution_sealed as "resolutionSealed", resolved_at as "resolvedAt",
        resolver_email as "resolverEmail", is_hr as "isHr"
        from app_econtract_consent_withdrawal(${docId}::uuid)`,
    );
    const row = result.rows[0] as
      | {
          id: string;
          status: ConsentWithdrawalStatus;
          requestSealed: Envelope | null;
          requestedAt: string | Date;
          resolutionSealed: Envelope | null;
          resolvedAt: string | Date | null;
          resolverEmail: string | null;
          isHr: boolean;
        }
      | undefined;
    if (!row) return null;
    const keys = this.keys();
    const req = row.requestSealed
      ? unseal<{ note: string | null }>(row.requestSealed, requestAddress(tenant, row.id), keys)
      : null;
    const res = row.resolutionSealed
      ? unseal<{ legalReason: string | null; hrNote: string | null }>(
          row.resolutionSealed,
          resolutionAddress(tenant, docId),
          keys,
        )
      : null;
    return {
      id: row.id,
      status: row.status,
      requestedAt: new Date(row.requestedAt),
      resolvedAt: row.resolvedAt ? new Date(row.resolvedAt) : null,
      requestNote: req?.note ?? null,
      legalReason: row.status === "retained_legal" ? (res?.legalReason ?? null) : null,
      hrNote: row.isHr ? (res?.hrNote ?? null) : null,
      resolverEmail: row.isHr ? row.resolverEmail : null,
    };
  }

  // 직원의 동의 철회 요청(C8). 이유는 선택 사항이다(사유 없이 요청 가능).
  async requestWithdrawal(tx: Tx, id: string, noteInput?: unknown) {
    await lockTimeline(tx);
    await requireSubscribed(tx, "econtract");
    if (typeof id !== "string" || !UUID.test(id))
      throw new ContractError("NOT_FOUND", "동의서를 찾을 수 없거나 요청할 수 없습니다.");
    const docId = id.toLowerCase();
    const note = parseOptionalText(noteInput, WITHDRAWAL_NOTE_MAX, "요청 메모");
    const tenant = await tenantIdOf(tx);
    const withdrawalId = randomUUID();
    const sealed = note
      ? JSON.stringify(seal({ note }, requestAddress(tenant, withdrawalId), this.keys()))
      : null;
    await tx.transaction(async (sp) => {
      const saved = await sp.execute(
        sql`select app_econtract_request_withdrawal(${withdrawalId}::uuid, ${docId}::uuid, ${sealed}::jsonb) as ok`,
      );
      if (!(saved.rows[0] as { ok: boolean }).ok)
        throw new ContractError(
          "CONFLICT",
          "철회 요청을 보낼 수 없는 문서이거나 이미 요청을 접수했습니다.",
        );
      await recordAudit(sp, {
        action: "econtract.consent.withdrawal_request",
        targetType: "econtract",
        targetId: docId,
        detail: { withdrawalId },
      });
    });
    return { id: docId, withdrawalId, status: "requested" as const };
  }

  // HR의 동의 철회 처리(C9). 같은 트랜잭션에서 감사 로그와 타 모듈 이벤트(consent_withdrawn)를 기록한다.
  async resolveWithdrawal(
    tx: Tx,
    id: string,
    resolutionInput: unknown,
    options: { legalReason?: unknown; hrNote?: unknown } = {},
  ) {
    await lockTimeline(tx);
    await requireSubscribed(tx, "econtract");
    if (typeof id !== "string" || !UUID.test(id))
      throw new ContractError("NOT_FOUND", "동의서를 찾을 수 없거나 처리할 권한이 없습니다.");
    const docId = id.toLowerCase();
    if (
      typeof resolutionInput !== "string" ||
      !RESOLUTIONS.has(resolutionInput as ConsentWithdrawalResolution)
    )
      throw new ContractError("INPUT", "처리 방식을 고르세요.");
    const resolution = resolutionInput as ConsentWithdrawalResolution;
    const legalReason = parseOptionalText(
      options.legalReason,
      WITHDRAWAL_REASON_MAX,
      "법령 보관 사유",
    );
    const hrNote = parseOptionalText(options.hrNote, WITHDRAWAL_REASON_MAX, "처리 메모");
    if (resolution === "retained_legal" && !legalReason)
      throw new ContractError(
        "INPUT",
        "법에 정한 이유로 계속 보관하려면 직원에게 알릴 사유를 적으세요.",
      );
    if (resolution === "stopped_deleted" && legalReason)
      throw new ContractError("INPUT", "수집 중지·파기 처리에는 법령 보관 사유를 적지 않습니다.");
    const tenant = await tenantIdOf(tx);
    const today = await todayOf(tx);
    const sealed = JSON.stringify(
      seal(
        { legalReason: resolution === "retained_legal" ? legalReason : null, hrNote },
        resolutionAddress(tenant, docId),
        this.keys(),
      ),
    );
    let resolved: { withdrawalId: string; employeeId: string; template: string } | undefined;
    await tx.transaction(async (sp) => {
      const result = await sp.execute(
        sql`select withdrawal_id as "withdrawalId", employee_id as "employeeId", template
          from app_econtract_resolve_withdrawal(${docId}::uuid, ${resolution}, ${sealed}::jsonb)`,
      );
      resolved = result.rows[0] as
        | { withdrawalId: string; employeeId: string; template: string }
        | undefined;
      if (!resolved)
        throw new ContractError("CONFLICT", "처리할 철회 요청을 찾을 수 없거나 이미 처리됐습니다.");
      const target = resolved;
      await recordAudit(sp, {
        action: "econtract.consent.withdrawal_resolve",
        targetType: "econtract",
        targetId: docId,
        detail: { withdrawalId: target.withdrawalId, resolution },
      });
      // 같은 저장점 안에서 타 모듈에 consent_withdrawn 이벤트를 알린다(C9·PRD 14.4-11).
      await asSystem(sp, () =>
        recordEvents(sp, [
          {
            kind: "consent_withdrawn",
            phase: "confirmed",
            subjectType: "employee",
            subjectId: target.employeeId,
            changeId: target.withdrawalId,
            effectiveDate: today,
            payload: {
              documentId: docId,
              template: target.template,
              resolution,
              withdrawalId: target.withdrawalId,
            },
          },
        ]),
      );
    });
    if (!resolved)
      throw new ContractError("CONFLICT", "처리할 철회 요청을 찾을 수 없거나 이미 처리됐습니다.");
    return {
      id: docId,
      withdrawalId: resolved.withdrawalId,
      status: resolution,
    };
  }
}

export const contractConsents = new ContractConsents();
