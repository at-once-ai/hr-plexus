import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { econtractKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudit } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import { BUILTIN, BUILTIN_REVISION } from "./builtin";
import {
  type Area,
  areaOf,
  type Content,
  isKind,
  KINDS,
  type Kind,
  parseContent,
  UPLOAD_KIND,
} from "./content";
import { seal, unseal } from "./crypto";
import { contractTemplates, contractTemplateVersions } from "./schema";
import { ContractError, expectedRevision, nextRevision, UUID } from "./terms";

export type TemplateRef = { id: string | null; kind: Kind; revision: number };
export type Template = TemplateRef & { name: string; content: Content };

const MAX_TEMPLATES = 100;
const unavailable = () =>
  new ContractError("NOT_FOUND", "서식을 찾을 수 없거나 사용할 권한이 없습니다.");
const conflict = () =>
  new ContractError(
    "CONFLICT",
    "서식이 그사이 바뀌었거나 사용이 중지됐습니다. 화면을 새로고침해 확인하세요.",
  );

// 구역마다 쓰는 사람과 고치는 사람이 다르다. HR은 전사 HR, 업무 계약은 관리자가 고친다(V5·Z4).
async function context(tx: Tx, area: Area, edit: boolean) {
  await requireSubscribed(tx, "econtract");
  const result = await tx.execute(
    sql`select app_tenant_id() as tenant, app_user_id() as actor,
      app_econtract_template_access(${area}, false) as use, app_econtract_template_access(${area}, true) as edit`,
  );
  const row = result.rows[0] as { tenant: string; actor: string; use: boolean; edit: boolean };
  if (!row.use) throw unavailable();
  if (edit && !row.edit)
    throw new ContractError(
      "NOT_FOUND",
      area === "business"
        ? "서식은 업무 계약 관리자만 고칠 수 있습니다."
        : "서식은 전사 범위 HR 담당자만 고칠 수 있습니다.",
    );
  return row;
}
const address = (tenant: string, id: string, revision: number) => ({
  tenant,
  document: `template:${id}`,
  revision,
});

export class ContractTemplates {
  constructor(private readonly keys: () => RecordKeys = econtractKeys) {}

  // 새 계약에 쓸 수 있는 회사 서식
  async list(tx: Tx, area: Area = "hr") {
    await context(tx, area, false);
    const rows = await tx
      .select({
        id: contractTemplates.id,
        kind: contractTemplates.kind,
        revision: contractTemplates.revision,
        name: contractTemplateVersions.name,
      })
      .from(contractTemplates)
      .innerJoin(
        contractTemplateVersions,
        and(
          eq(contractTemplateVersions.templateId, contractTemplates.id),
          eq(contractTemplateVersions.revision, contractTemplates.revision),
        ),
      )
      .where(and(eq(contractTemplates.status, "active"), eq(contractTemplates.area, area)))
      .orderBy(asc(contractTemplateVersions.name), asc(contractTemplates.id));
    return rows.filter((row): row is typeof row & { kind: Kind } => isKind(row.kind));
  }

  // ref는 기본 서식의 종류 또는 회사 서식의 ID다.
  async read(tx: Tx, ref: string): Promise<Template> {
    if (ref === UPLOAD_KIND) throw unavailable();
    if (isKind(ref)) {
      await context(tx, areaOf(ref), false);
      return {
        id: null,
        kind: ref,
        revision: BUILTIN_REVISION,
        name: KINDS[ref],
        content: BUILTIN[ref],
      };
    }
    if (typeof ref !== "string" || !UUID.test(ref)) throw unavailable();
    const [row] = await tx
      .select()
      .from(contractTemplates)
      .innerJoin(
        contractTemplateVersions,
        and(
          eq(contractTemplateVersions.templateId, contractTemplates.id),
          eq(contractTemplateVersions.revision, contractTemplates.revision),
        ),
      )
      .where(eq(contractTemplates.id, ref));
    if (!row) throw unavailable();
    const { id, kind, status, revision, area } = row.econtract_templates;
    const c = await context(tx, area, false);
    if (status !== "active") throw conflict();
    if (!isKind(kind)) throw unavailable();
    return {
      id,
      kind,
      revision,
      name: row.econtract_template_versions.name,
      content: unseal<Content>(
        row.econtract_template_versions.sealed,
        address(c.tenant, id, revision),
        this.keys(),
      ),
    };
  }

  // 계약을 만드는 순간에도 화면에서 본 판과 같은지 확인한다.
  async resolve(tx: Tx, input: unknown): Promise<Template> {
    const ref = (input ?? {}) as Partial<TemplateRef>;
    if (!isKind(ref.kind) || !(ref.id === null || typeof ref.id === "string"))
      throw new ContractError("INPUT", "서식을 고르세요.");
    const template = await this.read(tx, ref.id ?? ref.kind);
    if (template.revision !== ref.revision || template.kind !== ref.kind) throw conflict();
    return template;
  }

  async save(
    tx: Tx,
    input: {
      id: string | null;
      kind: unknown;
      expectedRevision: number;
      name: unknown;
      content: unknown;
    },
  ) {
    await lockTimeline(tx);
    if (!isKind(input.kind) || input.kind === UPLOAD_KIND)
      throw new ContractError("INPUT", "서식의 종류를 확인하세요.");
    const area = areaOf(input.kind);
    const c = await context(tx, area, true);
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 60 || /[\p{Cc}{}]/u.test(name))
      throw new ContractError("INPUT", "서식 이름은 60자 이내로 입력하세요.");
    const content = parseContent(input.kind, input.content);
    let id = input.id;
    let revision = 1;
    if (id === null) {
      if ((await this.list(tx, area)).length >= MAX_TEMPLATES)
        throw new ContractError(
          "CONFLICT",
          `서식은 ${MAX_TEMPLATES}개까지 쓸 수 있습니다. 쓰지 않는 서식을 중지하세요.`,
        );
      id = randomUUID();
    } else {
      expectedRevision(input.expectedRevision);
      const current = await this.read(tx, UUID.test(id) ? id : "");
      if (current.revision !== input.expectedRevision || current.kind !== input.kind)
        throw conflict();
      revision = nextRevision(current.revision);
    }
    const target = id;
    const kind = input.kind;
    const sealed = seal(content, address(c.tenant, target, revision), this.keys());
    await tx.transaction(async (sp) => {
      if (revision === 1)
        await sp
          .insert(contractTemplates)
          .values({ id: target, kind, revision, createdBy: c.actor });
      await sp
        .insert(contractTemplateVersions)
        .values({ templateId: target, revision, name, sealed, createdBy: c.actor });
      await recordAudit(sp, {
        action: revision === 1 ? "econtract.template.create" : "econtract.template.revise",
        targetType: "econtract_template",
        targetId: target,
        detail: { revision },
      });
      if (revision > 1)
        await sp
          .update(contractTemplates)
          .set({ revision })
          .where(eq(contractTemplates.id, target));
    });
    return { id: target, revision };
  }

  async stop(tx: Tx, id: string, expected: number) {
    await lockTimeline(tx);
    expectedRevision(expected);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    const [row] = await tx.select().from(contractTemplates).where(eq(contractTemplates.id, id));
    if (!row) throw unavailable();
    await context(tx, row.area, true);
    if (row.status !== "active" || row.revision !== expected) throw conflict();
    await tx.transaction(async (sp) => {
      await recordAudit(sp, {
        action: "econtract.template.stop",
        targetType: "econtract_template",
        targetId: id,
        detail: { revision: expected },
      });
      await sp
        .update(contractTemplates)
        .set({ status: "stopped" })
        .where(eq(contractTemplates.id, id));
    });
    return { id };
  }
}
