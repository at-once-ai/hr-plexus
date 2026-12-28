import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { econtractKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudits, todayOf } from "@/modules/auth";
import { employeesByIds, getTenant } from "@/modules/core-hr";
import type { BulkCheck, BulkProblem, BulkRow } from "./batch-view";
import { bulkTemplate, readBulkSheet, type SheetRow } from "./bulk-sheet";
import {
  checkFields,
  fillable,
  hasMoney,
  isExternalKind,
  isSoloKind,
  parseFilled,
} from "./content";
import { seal } from "./crypto";
import { companySigner, contractActor, dueOn, requireSize } from "./drafts";
import { requirePrintable } from "./pdf";
import { contractBatches, contractDrafts, contractRequests, contractRevisions } from "./schema";
import { contractEndDate, type Snapshot } from "./snapshot";
import { ContractTemplates, type Template } from "./templates";
import { ContractError, UUID } from "./terms";

export type BulkOptions = {
  template: unknown;
  companySignerId: unknown;
  companySignerName: unknown;
  // 엑셀에서 비운 칸에 넣을 모두 같은 내용. 금액은 받지 않는다(B3).
  common: unknown;
  days: unknown;
};
type Person = { empNo: string; employeeId: string; userId: string | null; open: number };
type Ready = { row: BulkRow; open: number; employeeId: string; userId: string; snapshot: Snapshot };
const CHUNK = 50;
const chunks = <T>(items: T[]) =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) =>
    items.slice(i * CHUNK, (i + 1) * CHUNK),
  );

// 엑셀로 여러 명의 계약을 한 번에 만들고 요청한다. 파일은 메모리에서만 읽는다(B7).
export class ContractBulk {
  private readonly templates: ContractTemplates;
  constructor(private readonly keys: () => RecordKeys = econtractKeys) {
    this.templates = new ContractTemplates(keys);
  }

  async sheet(tx: Tx, ref: string) {
    const template = await this.templates.read(tx, ref);
    requireInternal(template);
    return {
      name: template.name,
      file: await bulkTemplate(template.name, template.content, template.kind),
    };
  }

  // 저장하지 않고 검사만 한다.
  async check(tx: Tx, file: Uint8Array, options: BulkOptions): Promise<BulkCheck> {
    const result = await this.prepare(tx, file, options);
    return !result.ok
      ? { ok: false, problems: result.problems }
      : { ok: true, rows: result.ready.map((r) => r.row), digest: result.digest };
  }

  // 확인한 파일을 처음부터 다시 검사해 전원을 만들고 요청한다. 하나라도 실패하면 모두 되돌린다.
  async request(
    tx: Tx,
    file: Uint8Array,
    options: BulkOptions,
    confirm: { digest: unknown; amounts: unknown; duplicates: unknown },
  ) {
    const result = await this.prepare(tx, file, options);
    if (!result.ok || result.digest !== confirm.digest)
      throw new ContractError(
        "CONFLICT",
        "확인한 뒤 인사 정보나 서식이 바뀌었습니다. 파일을 다시 검사하세요.",
      );
    const { ready, template, signer, actor, tenant, days } = result;
    const solo = signer === null;
    if (confirm.amounts !== true)
      throw new ContractError(
        "INPUT",
        hasMoney(template.content)
          ? "전원의 내용과 금액을 확인했는지 표시하세요."
          : "전원의 내용을 확인했는지 표시하세요.",
      );
    if (ready.some((r) => r.row.open) && confirm.duplicates !== true)
      throw new ContractError("INPUT", "이미 진행 중인 계약이 있는 직원을 확인하세요.");
    const batch = randomUUID();
    const due = await dueOn(tx, days);
    const kind = `${template.kind}-v2`;
    const items = ready.map((r) => {
      const id = randomUUID();
      return {
        ...r,
        id,
        sealed: seal(r.snapshot, { tenant, document: id, revision: 1 }, this.keys()),
      };
    });
    const nextStatus = solo ? "company_signed" : "requested";
    await tx.transaction(async (sp) => {
      await sp.insert(contractBatches).values({
        id: batch,
        template: kind,
        companySignerId: signer?.id ?? null,
        size: items.length,
        dueOn: due,
        createdBy: actor,
      });
      await recordAudits(sp, [
        {
          action: "econtract.batch.create",
          targetType: "econtract_batch",
          targetId: batch,
          detail: { size: items.length, dueOn: due },
        },
      ]);
      for (const part of chunks(items)) {
        await sp.insert(contractDrafts).values(
          part.map((item) => ({
            id: item.id,
            batchId: batch,
            employeeId: item.employeeId,
            employeeUserId: item.userId,
            companySignerId: signer?.id ?? null,
            companySignerName: signer?.typed ?? null,
            template: kind,
            revision: 1,
            createdBy: actor,
          })),
        );
        await sp.insert(contractRevisions).values(
          part.map((item) => ({
            documentId: item.id,
            revision: 1,
            sealed: item.sealed,
            expiresOn: contractEndDate(item.snapshot),
            createdBy: actor,
          })),
        );
        await sp.insert(contractRequests).values(
          part.map((item) => ({
            documentId: item.id,
            revision: 1,
            dueOn: due,
            createdBy: actor,
          })),
        );
        await recordAudits(
          sp,
          part.flatMap((item) => [
            {
              action: "econtract.create",
              targetType: "econtract",
              targetId: item.id,
              detail: { revision: 1, batch },
            },
            {
              action: "econtract.request",
              targetType: "econtract",
              targetId: item.id,
              detail: { revision: 1, dueOn: due, batch },
            },
          ]),
        );
      }
      await sp
        .update(contractDrafts)
        .set({ status: nextStatus })
        .where(eq(contractDrafts.batchId, batch));
    });
    return { id: batch, count: items.length, solo };
  }

  private async prepare(tx: Tx, file: Uint8Array, options: BulkOptions) {
    const { tenant, actor } = await contractActor(tx);
    const days = Number(options.days);
    const template = await this.templates.resolve(tx, options.template);
    requireInternal(template);
    const solo = isSoloKind(template.kind);
    let signer: { id: string; name: string; typed: string | null } | null = null;
    if (solo) {
      if (
        options.companySignerId !== undefined &&
        options.companySignerId !== null &&
        options.companySignerId !== ""
      )
        throw new ContractError("INPUT", "이 서식은 회사 서명자 없이 직원만 서명합니다.");
    } else {
      if (typeof options.companySignerId !== "string" || !UUID.test(options.companySignerId))
        throw new ContractError("INPUT", "회사 서명자를 고르세요.");
      const signerId = options.companySignerId.toLowerCase();
      if (signerId === actor)
        throw new ContractError(
          "INPUT",
          "일괄 등록에서는 요청하는 사람이 회사 서명자가 될 수 없습니다. 다른 사람을 고르세요.",
        );
      signer = {
        id: signerId,
        ...(await companySigner(tx, signerId, options.companySignerName)),
      };
    }
    const common = commonValues(template, options.common);
    const sheet = await readBulkSheet(file, template.content, template.kind);
    // 인사 정보를 읽기 전부터 저장할 때까지 발령과 겹치지 않게 한다.
    await lockTimeline(tx);
    await dueOn(tx, days);
    const { ready, problems } = await this.match(tx, template, signer, common, sheet.rows);
    const all = [...sheet.problems, ...problems].sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
    if (all.length) return { ok: false as const, problems: all };
    // 진행 중인 계약 수가 들어 있어, 같은 파일을 두 번 요청하면 두 번째는 달라진 것으로 본다.
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          signer?.id ?? null,
          days,
          ready.map((r) => [r.employeeId, r.open, r.snapshot]),
        ]),
      )
      .digest("hex");
    return { ok: true as const, ready, digest, template, signer, actor, tenant, days };
  }

  // 줄마다 직원을 찾고 칸을 검사한다. 고칠 곳을 한 번에 알 수 있게 모두 모은다.
  private async match(
    tx: Tx,
    template: Template,
    signer: { id: string; name: string } | null,
    common: Record<string, string>,
    rows: SheetRow[],
  ) {
    const problems: BulkProblem[] = [];
    const ready: Ready[] = [];
    const found = await tx.execute(
      sql`select emp_no as "empNo", employee_id as "employeeId", user_id as "userId", open
        from app_econtract_bulk_people(array(select jsonb_array_elements_text(${JSON.stringify([
          ...new Set(rows.map((r) => r.empNo)),
        ])}::jsonb)), ${template.kind})`,
    );
    const people = new Map((found.rows as Person[]).map((p) => [p.empNo, p]));
    const date = await todayOf(tx);
    const details = await employeesByIds(
      tx,
      [...people.values()].map((p) => p.employeeId),
      date,
    );
    const company = (await getTenant(tx)).name;
    const lines = new Map<string, number>();
    for (const { row, empNo, name, values: typed, unread } of rows) {
      const bad = (column: string | null, message: string) => {
        if (!column || !unread.has(column)) problems.push({ row, column, message });
      };
      const before = problems.length;
      const person = people.get(empNo);
      const detail = person && details.get(person.employeeId);
      const first = lines.get(empNo);
      if (!empNo) bad("사번", "사번을 적으세요.");
      else if (first) bad("사번", `${first}행과 같은 사번입니다. 한 사람은 한 줄만 적으세요.`);
      else if (!person || !detail)
        bad("사번", "내 권한 범위의 재직·휴직자 중에 이 사번이 없습니다.");
      // 이름이 다르면 사번을 잘못 적은 것일 수 있어 등록하지 않는다.
      else if (detail.name !== name) bad("직원 이름", "이 사번의 이름과 다릅니다.");
      else if (!person.userId) bad("사번", "이 직원은 쓸 수 있는 계정이 없어 서명할 수 없습니다.");
      else if (signer && person.userId === signer.id)
        bad("사번", "회사 서명자 본인의 계약은 함께 등록할 수 없습니다.");
      if (empNo && !first) lines.set(empNo, row);
      const raw = Object.fromEntries(
        fillable(template.content, template.kind).map((f) => [
          f.name,
          typed[f.name] || common[f.name] || "",
        ]),
      );
      const checked = checkFields(template.content, raw, template.kind);
      for (const p of checked.problems) bad(p.name, p.message);
      if (problems.length > before || unread.size || !person?.userId || !detail) continue;
      const system = {
        회사명: company,
        "직원 이름": detail.name,
        사번: detail.empNo,
        소속: detail.org ?? "소속 없음",
        입사일: detail.hireDate,
        ...(signer && { "회사 서명자": signer.name }),
      };
      const snapshot: Snapshot = {
        format: 2,
        kind: template.kind,
        template: { id: template.id, name: template.name, revision: template.revision },
        content: template.content,
        system,
        capturedOn: date,
        ...parseFilled(
          template.content,
          {
            values: checked.values,
            confirmed: hasMoney(template.content),
          },
          template.kind,
        ),
      };
      try {
        requireSize(snapshot);
        await requirePrintable(snapshot);
      } catch (error) {
        if (!(error instanceof ContractError)) throw error;
        bad(null, error.message);
        continue;
      }
      ready.push({
        row: { row, system, values: snapshot.values, open: person.open > 0 },
        open: person.open,
        employeeId: person.employeeId,
        userId: person.userId,
        snapshot,
      });
    }
    return { ready, problems };
  }
}

function requireInternal({ kind }: Template) {
  if (isExternalKind(kind))
    throw new ContractError("INPUT", "외부인과의 계약은 일괄 등록할 수 없습니다. 한 건씩 쓰세요.");
}
// 모두 같은 내용. 비운 금액이 조용히 채워지지 않도록 금액 칸은 받지 않는다(B3).
function commonValues(template: Template, input: unknown) {
  const allowed = fillable(template.content, template.kind);
  const given = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const money = allowed.find(
    (f) => f.type === "money" && (given as Record<string, unknown>)[f.name],
  );
  if (money)
    throw new ContractError("INPUT", `${money.name}: 금액은 엑셀에 사람마다 적어야 합니다.`);
  return parseFilled(
    template.content,
    {
      values: { ...Object.fromEntries(allowed.map((f) => [f.name, ""])), ...given },
      confirmed: false,
    },
    template.kind,
  ).values;
}
