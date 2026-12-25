import { and, asc, eq, sql } from "drizzle-orm";
import { helpdeskKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudit } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import { type HoldReason, relatedEvidence, type Source, selectEvidence } from "./answer-policy";
import { decryptRegulation } from "./crypto";
import { contentOf, HelpdeskError, notFound } from "./fields";
import { helpdeskVersions } from "./schema";

// 직원이 지금 볼 수 있는 게시 조항 전체. 상한을 넘으면 일부만 쓰지 않고 넘었다고 알린다.
export async function loadEvidence(tx: Tx, keySource: () => RecordKeys = helpdeskKeys) {
  await lockTimeline(tx);
  await requireSubscribed(tx, "hr_ops");
  const context = await tx.execute(
    sql`select app_tenant_id() as tenant,app_helpdesk_actor() and not app_is_system() as ok`,
  );
  const c = context.rows[0] as { tenant: string; ok: boolean };
  if (!c.ok) throw notFound();
  const rows = await tx
    .select()
    .from(helpdeskVersions)
    .where(
      and(
        eq(helpdeskVersions.tenantId, c.tenant),
        eq(helpdeskVersions.status, "published"),
        sql`${helpdeskVersions.effectiveFrom}<=app_today() and (${helpdeskVersions.effectiveTo} is null or ${helpdeskVersions.effectiveTo}>=app_today())`,
      ),
    )
    .orderBy(asc(helpdeskVersions.id))
    .limit(51);
  if (rows.length > 50) return { sources: [], exceeded: true, documents: rows.length };
  const sources: Source[] = [];
  const keys = rows.length ? keySource() : null;
  let bytes = 0;
  let exceeded = false;
  for (const row of rows) {
    let content: ReturnType<typeof contentOf>;
    try {
      content = contentOf(
        decryptRegulation(
          row.sealed,
          { tenant: c.tenant, document: row.documentId, version: row.id },
          keys as RecordKeys,
        ),
      );
    } catch {
      throw new HelpdeskError("CRYPTO", "규정 보호 정보를 처리할 수 없습니다.");
    }
    if (content.clauses.length !== row.clauseCount)
      throw new HelpdeskError("CRYPTO", "규정 보호 정보를 처리할 수 없습니다.");
    bytes += Buffer.byteLength(JSON.stringify(content), "utf8");
    if (bytes > 4 * 1024 * 1024) {
      exceeded = true;
      break;
    }
    for (const clause of content.clauses)
      sources.push({
        clauseId: clause.id,
        versionId: row.id,
        documentId: row.documentId,
        number: row.number,
        effectiveFrom: row.effectiveFrom,
        title: content.title,
        name: clause.name,
        body: clause.body,
        ...(content.reference ? { reference: content.reference } : {}),
      });
  }
  return { sources: exceeded ? [] : sources, exceeded, documents: rows.length };
}

export async function retrieveEvidence(
  tx: Tx,
  question: string,
  keySource: () => RecordKeys = helpdeskKeys,
) {
  const { sources, exceeded, documents } = await loadEvidence(tx, keySource);
  const selected: { sources: Source[]; reason: HoldReason | null } = exceeded
    ? { sources: [], reason: "search_capacity" }
    : selectEvidence(question, sources);
  const result = {
    ...selected,
    relatedSources:
      !exceeded &&
      (selected.reason === "conflicting_evidence" || selected.reason === "search_capacity")
        ? relatedEvidence(question, sources)
        : [],
  };
  await recordAudit(tx, {
    action: "helpdesk.answer.search",
    detail: {
      documents,
      selected: result.sources.length,
      result: result.reason ?? "selected",
    },
  });
  return result;
}
