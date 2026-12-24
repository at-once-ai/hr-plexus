import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { helpdeskKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { AccessDeniedError, currentActor, recordAudit, requirePermission } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import { decryptRegulation, encryptRegulation } from "./crypto";
import {
  conflict,
  contentOf,
  datesOf,
  HELP_DESK_LIMITS,
  HelpdeskError,
  idOf,
  notFound,
  type RegulationContent,
  revisionOf,
} from "./fields";
import { requireStandaloneRegulation } from "./package-ownership";
import { helpdeskDocuments, helpdeskVersions } from "./schema";

type Version = typeof helpdeskVersions.$inferSelect;
export type RegulationDraftInput = {
  documentId?: string;
  expectedRevision: number;
  title: string;
  clauses: { name: string; body: string }[];
  effectiveFrom: string;
  effectiveTo?: string | null;
};

async function context(tx: Tx) {
  await requireSubscribed(tx, "hr_ops");
  const result = await tx.execute(
    sql`select app_tenant_id() as tenant,app_user_id() as actor,app_helpdesk_actor() as ok`,
  );
  const row = result.rows[0] as { tenant: string; actor: string | null; ok: boolean };
  if (!row.ok || !row.actor) throw notFound();
  return { tenant: row.tenant, actor: row.actor };
}
async function management(tx: Tx) {
  const c = await context(tx);
  await requirePermission(tx, "hr.all", {
    action: "helpdesk.regulation.manage",
    targetType: "regulation",
  });
  return c;
}
async function system(tx: Tx, action: string) {
  if ((await currentActor(tx))?.kind !== "system")
    throw new AccessDeniedError("헬프데스크 키 도구는 서버 명령에서만 실행하세요.", { action });
  const result = await tx.execute(sql`select app_tenant_id() as tenant,app_actor_ok() as ok`);
  const c = result.rows[0] as { tenant: string | null; ok: boolean };
  if (!c.tenant || !c.ok) throw notFound();
  return c.tenant;
}
const address = (row: Version) => ({
  tenant: row.tenantId,
  document: row.documentId,
  version: row.id,
});
function decode(row: Version, keys: RecordKeys): RegulationContent {
  try {
    const content = contentOf(decryptRegulation(row.sealed, address(row), keys));
    if (content.clauses.length !== row.clauseCount) throw notFound();
    return content;
  } catch {
    throw new HelpdeskError("CRYPTO", "규정 보호 정보를 처리할 수 없습니다. 키 설정을 확인하세요.");
  }
}
function metadata(row: Version, revision: number) {
  return {
    id: row.id,
    documentId: row.documentId,
    number: row.number,
    revision,
    status: row.status,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
  };
}

// 서버 전용 규정 기반. UI/검색/LLM/크레딧 서비스는 후속 단계에서 이 창구에 연결한다.
export class Regulations {
  constructor(private readonly keys: () => RecordKeys = helpdeskKeys) {}

  async createDraft(tx: Tx, input: RegulationDraftInput) {
    await lockTimeline(tx);
    const c = await management(tx);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new HelpdeskError("INPUT", "규정 입력을 확인하세요.");
    revisionOf(input.expectedRevision);
    if (
      !Array.isArray(input.clauses) ||
      input.clauses.length < 1 ||
      input.clauses.length > HELP_DESK_LIMITS.clauses
    )
      throw new HelpdeskError("INPUT", "규정 조항은 1~100개로 입력하세요.");
    const content = contentOf({
      title: input.title,
      clauses: input.clauses.map((clause) => ({
        id: crypto.randomUUID(),
        name: clause?.name,
        body: clause?.body,
      })),
    });
    const dates = datesOf(input.effectiveFrom, input.effectiveTo ?? null);
    const documentId =
      input.documentId === undefined ? crypto.randomUUID() : idOf(input.documentId);
    if (input.documentId !== undefined) await requireStandaloneRegulation(tx, documentId);
    if (input.documentId === undefined && input.expectedRevision !== 0) throw conflict();
    const keys = this.keys();
    return tx.transaction(async (sp) => {
      if (input.documentId === undefined)
        await sp
          .insert(helpdeskDocuments)
          .values({ id: documentId, tenantId: c.tenant, createdBy: c.actor });
      const [document] = await sp
        .select()
        .from(helpdeskDocuments)
        .where(and(eq(helpdeskDocuments.tenantId, c.tenant), eq(helpdeskDocuments.id, documentId)));
      if (!document) throw notFound();
      if (document.revision !== input.expectedRevision) throw conflict();
      const [last] = await sp
        .select({ number: helpdeskVersions.number })
        .from(helpdeskVersions)
        .where(
          and(eq(helpdeskVersions.tenantId, c.tenant), eq(helpdeskVersions.documentId, documentId)),
        )
        .orderBy(desc(helpdeskVersions.number))
        .limit(1);
      const id = crypto.randomUUID();
      const number = (last?.number ?? 0) + 1;
      await recordAudit(sp, {
        action: "helpdesk.regulation.draft",
        targetType: "regulation",
        targetId: id,
        detail: {
          documentId,
          number,
          revision: document.revision + 1,
          clauses: content.clauses.length,
        },
      });
      await sp.insert(helpdeskVersions).values({
        id,
        tenantId: c.tenant,
        documentId,
        number,
        ...dates,
        clauseCount: content.clauses.length,
        createdBy: c.actor,
        sealed: encryptRegulation(
          content,
          { tenant: c.tenant, document: documentId, version: id },
          keys,
        ),
      });
      return { id, documentId, number, revision: document.revision + 1 };
    });
  }

  async read(tx: Tx, versionId: string) {
    await lockTimeline(tx);
    const c = await context(tx);
    const id = idOf(versionId);
    const [row] = await tx
      .select()
      .from(helpdeskVersions)
      .where(and(eq(helpdeskVersions.tenantId, c.tenant), eq(helpdeskVersions.id, id)));
    if (!row) throw notFound();
    const [document] = await tx
      .select()
      .from(helpdeskDocuments)
      .where(
        and(eq(helpdeskDocuments.tenantId, c.tenant), eq(helpdeskDocuments.id, row.documentId)),
      );
    if (!document) throw notFound();
    const content = decode(row, this.keys());
    await recordAudit(tx, {
      action: "helpdesk.regulation.view",
      targetType: "regulation",
      targetId: id,
    });
    return { ...metadata(row, document.revision), ...content };
  }

  async list(tx: Tx, options: { page?: number; management?: boolean } = {}) {
    await lockTimeline(tx);
    const c = options.management ? await management(tx) : await context(tx);
    const page = options.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      throw new HelpdeskError("INPUT", "규정 목록 페이지를 확인하세요.");
    const conditions = [eq(helpdeskVersions.tenantId, c.tenant)];
    if (!options.management)
      conditions.push(
        sql`${helpdeskVersions.status}='published' and ${helpdeskVersions.effectiveFrom}<=app_today() and (${helpdeskVersions.effectiveTo} is null or ${helpdeskVersions.effectiveTo}>=app_today())`,
      );
    const rows = await tx
      .select({ row: helpdeskVersions, revision: helpdeskDocuments.revision })
      .from(helpdeskVersions)
      .innerJoin(
        helpdeskDocuments,
        and(
          eq(helpdeskDocuments.tenantId, helpdeskVersions.tenantId),
          eq(helpdeskDocuments.id, helpdeskVersions.documentId),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(helpdeskVersions.effectiveFrom), asc(helpdeskVersions.id))
      .limit(HELP_DESK_LIMITS.pageSize + 1)
      .offset((page - 1) * HELP_DESK_LIMITS.pageSize);
    const keys = this.keys();
    const items = rows.slice(0, HELP_DESK_LIMITS.pageSize).map(({ row, revision }) => {
      const content = decode(row, keys);
      return {
        ...metadata(row, revision),
        title: content.title,
        kind: content.reference?.kind ?? null,
        clauseCount: row.clauseCount,
      };
    });
    await recordAudit(tx, {
      action: "helpdesk.regulation.list",
      targetType: "regulation",
      detail: { page, management: options.management === true },
    });
    return { page, items, hasMore: rows.length > HELP_DESK_LIMITS.pageSize };
  }

  private async transition(
    tx: Tx,
    versionId: string,
    expectedRevision: number,
    status: "published" | "stopped",
  ) {
    await lockTimeline(tx);
    const c = await management(tx);
    const id = idOf(versionId);
    revisionOf(expectedRevision);
    return tx.transaction(async (sp) => {
      const [row] = await sp
        .select()
        .from(helpdeskVersions)
        .where(and(eq(helpdeskVersions.tenantId, c.tenant), eq(helpdeskVersions.id, id)));
      if (!row) throw notFound();
      await requireStandaloneRegulation(sp, row.documentId);
      const [document] = await sp
        .select()
        .from(helpdeskDocuments)
        .where(
          and(eq(helpdeskDocuments.tenantId, c.tenant), eq(helpdeskDocuments.id, row.documentId)),
        );
      if (!document) throw notFound();
      if (
        document.revision !== expectedRevision ||
        row.status !== (status === "published" ? "draft" : "published")
      )
        throw conflict();
      decode(row, this.keys());
      if (status === "published") {
        const overlapping = await sp
          .select({ id: helpdeskVersions.id })
          .from(helpdeskVersions)
          .where(
            and(
              eq(helpdeskVersions.tenantId, c.tenant),
              eq(helpdeskVersions.documentId, row.documentId),
              eq(helpdeskVersions.status, "published"),
              sql`(${helpdeskVersions.effectiveTo} is null or ${helpdeskVersions.effectiveTo}>=${row.effectiveFrom}::date)`,
              sql`(${row.effectiveTo}::date is null or ${helpdeskVersions.effectiveFrom}<=${row.effectiveTo}::date)`,
            ),
          )
          .limit(1);
        if (overlapping.length)
          throw new HelpdeskError(
            "CONFLICT",
            "게시된 규정의 시행 기간과 겹칩니다. 기간을 확인하세요.",
          );
      }
      await recordAudit(sp, {
        action: status === "published" ? "helpdesk.regulation.publish" : "helpdesk.regulation.stop",
        targetType: "regulation",
        targetId: id,
        detail: { documentId: row.documentId, number: row.number, revision: expectedRevision + 1 },
      });
      const now = new Date();
      await sp
        .update(helpdeskVersions)
        .set(
          status === "published"
            ? { status, publishedBy: c.actor, publishedAt: now }
            : { status, stoppedBy: c.actor, stoppedAt: now },
        )
        .where(eq(helpdeskVersions.id, id));
      return { id, documentId: row.documentId, revision: expectedRevision + 1, status };
    });
  }
  publish(tx: Tx, versionId: string, expectedRevision: number) {
    return this.transition(tx, versionId, expectedRevision, "published");
  }
  stop(tx: Tx, versionId: string, expectedRevision: number) {
    return this.transition(tx, versionId, expectedRevision, "stopped");
  }

  async rotate(tx: Tx, batch = 20) {
    await lockTimeline(tx);
    const tenant = await system(tx, "helpdesk.keys.rotate");
    if (!Number.isSafeInteger(batch) || batch < 1 || batch > 50)
      throw new HelpdeskError("INPUT", "키 교체 배치는 1~50건으로 입력하세요.");
    const keys = this.keys();
    const rows = await tx
      .select()
      .from(helpdeskVersions)
      .where(
        and(
          eq(helpdeskVersions.tenantId, tenant),
          sql`${helpdeskVersions.sealed}->>'keyVersion'<>${keys.active}`,
        ),
      )
      .orderBy(asc(helpdeskVersions.id))
      .limit(batch);
    return tx.transaction(async (sp) => {
      for (const row of rows)
        await sp
          .update(helpdeskVersions)
          .set({ sealed: encryptRegulation(decode(row, keys), address(row), keys) })
          .where(eq(helpdeskVersions.id, row.id));
      if (rows.length)
        await recordAudit(sp, {
          action: "helpdesk.keys.rotate",
          detail: { count: rows.length, keyVersion: keys.active },
        });
      return { count: rows.length };
    });
  }

  async verifyKeys(tx: Tx) {
    await lockTimeline(tx);
    const tenant = await system(tx, "helpdesk.keys.verify");
    const keys = this.keys();
    let cursor: string | null = null;
    let count = 0;
    for (;;) {
      const rows: Version[] = await tx
        .select()
        .from(helpdeskVersions)
        .where(
          and(
            eq(helpdeskVersions.tenantId, tenant),
            ...(cursor ? [gt(helpdeskVersions.id, cursor)] : []),
          ),
        )
        .orderBy(asc(helpdeskVersions.id))
        .limit(20);
      for (const row of rows) {
        decode(row, keys);
        if (row.sealed.keyVersion !== keys.active)
          throw new HelpdeskError("CRYPTO", "활성 키로 교체되지 않은 규정이 있습니다.");
        count++;
      }
      if (rows.length < 20) break;
      cursor = rows.at(-1)?.id ?? null;
    }
    await recordAudit(tx, {
      action: "helpdesk.keys.verify",
      detail: { count, keyVersion: keys.active },
    });
    return { count };
  }
}
export const regulations = new Regulations();
