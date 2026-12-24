import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { helpdeskKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudit } from "@/modules/auth";
import { decryptRegulation } from "./crypto";
import { conflict, contentOf, HelpdeskError, idOf, notFound, revisionOf } from "./fields";
import { policyDocumentOwners, policyLinkDocuments, policyLinkSets } from "./link-schema";
import { PolicyPackageDrafts } from "./package-drafts";
import { PolicyPackageLinks } from "./package-links";
import { policyDrafts } from "./package-schema";
import { policyCaseReviews, policyChecks, policyEvents } from "./publish-schema";
import { helpdeskVersions } from "./schema";

// 검사 규칙이 바뀌면 올린다. AI 정답률이나 법률 적합성 검사가 아니다.
const CHECKER = "structure-v1";
const SEARCH_LIMITS = { documents: 50, bytes: 4 * 1024 * 1024 };

export type PolicyIssue = {
  code:
    | "not_linked"
    | "no_searchable_document"
    | "revision_already_used"
    | "document_not_effective"
    | "citation_not_linked"
    | "search_capacity";
  documentKey?: string;
  caseId?: string;
};
type Target = { draftId: string; expectedRevision: number; expectedSeq: number };
type Version = typeof helpdeskVersions.$inferSelect;

const inputError = () => new HelpdeskError("INPUT", "규정 묶음 요청을 확인하세요.");
const stateError = (message: string) => new HelpdeskError("STATE", message);
function exact(value: unknown, keys: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(value, k))
  )
    throw inputError();
}
async function scope(tx: Tx) {
  await lockTimeline(tx);
  const { rows } = await tx.execute(
    sql`select app_tenant_id() as tenant,app_user_id() as actor,app_today()::text as today,app_helpdesk_package_manager() as ok`,
  );
  const c = rows[0] as { tenant: string; actor: string | null; today: string; ok: boolean };
  if (!c.ok || !c.actor) throw notFound();
  return { tenant: c.tenant, actor: c.actor, today: c.today };
}
type Scope = Awaited<ReturnType<typeof scope>>;

async function draft(tx: Tx, c: Scope, value: string) {
  const id = idOf(value);
  const [row] = await tx
    .select()
    .from(policyDrafts)
    .where(and(eq(policyDrafts.tenantId, c.tenant), eq(policyDrafts.id, id)));
  if (!row) throw notFound();
  return row;
}
const eventsOf = (c: Scope, id: string) =>
  and(eq(policyEvents.tenantId, c.tenant), eq(policyEvents.draftId, id));
async function lastEvent(tx: Tx, c: Scope, id: string, kind?: "publish") {
  const [row] = await tx
    .select()
    .from(policyEvents)
    .where(and(eventsOf(c, id), ...(kind ? [eq(policyEvents.kind, kind)] : [])))
    .orderBy(desc(policyEvents.seq))
    .limit(1);
  return row;
}
// 화면이 보고 있던 판과 순번이 아니면 새 상태를 다시 읽게 한다.
async function current(tx: Tx, c: Scope, target: Target) {
  revisionOf(target.expectedRevision);
  revisionOf(target.expectedSeq);
  const row = await draft(tx, c, target.draftId);
  const seq = (await lastEvent(tx, c, row.id))?.seq ?? 0;
  if (row.revision !== target.expectedRevision || seq !== target.expectedSeq) throw conflict();
  return { id: row.id, revision: row.revision, seq };
}
type Current = Awaited<ReturnType<typeof current>>;

const checkOf = (c: Scope, s: Current) =>
  and(
    eq(policyChecks.tenantId, c.tenant),
    eq(policyChecks.draftId, s.id),
    eq(policyChecks.revision, s.revision),
    eq(policyChecks.stateSeq, s.seq),
    eq(policyChecks.checker, CHECKER),
  );
// 확인한 뒤 전사HR 권한을 잃은 사람의 확인은 세지 않는다. 기록은 그대로 남는다.
async function reviewsOf(tx: Tx, c: Scope, s: Current) {
  const rows = await tx
    .selectDistinct({ caseIndex: policyCaseReviews.caseIndex })
    .from(policyCaseReviews)
    .where(
      and(
        eq(policyCaseReviews.tenantId, c.tenant),
        eq(policyCaseReviews.draftId, s.id),
        eq(policyCaseReviews.revision, s.revision),
        eq(policyCaseReviews.stateSeq, s.seq),
        eq(policyCaseReviews.checker, CHECKER),
        sql`app_helpdesk_reviewer_ok(${policyCaseReviews.createdBy})`,
      ),
    );
  return new Set(rows.map((r) => r.caseIndex));
}
async function publishedVersions(tx: Tx, c: Scope, id: string) {
  const rows = await tx
    .select({
      id: helpdeskVersions.id,
      documentId: helpdeskVersions.documentId,
      number: helpdeskVersions.number,
      effectiveFrom: helpdeskVersions.effectiveFrom,
      effectiveTo: helpdeskVersions.effectiveTo,
    })
    .from(helpdeskVersions)
    .innerJoin(
      policyDocumentOwners,
      and(
        eq(policyDocumentOwners.tenantId, helpdeskVersions.tenantId),
        eq(policyDocumentOwners.documentId, helpdeskVersions.documentId),
      ),
    )
    .where(
      and(
        eq(helpdeskVersions.tenantId, c.tenant),
        eq(policyDocumentOwners.draftId, id),
        eq(helpdeskVersions.status, "published"),
      ),
    )
    .orderBy(asc(helpdeskVersions.id));
  return rows;
}
const effective = (v: Pick<Version, "effectiveFrom" | "effectiveTo">, today: string) =>
  v.effectiveFrom <= today && (v.effectiveTo === null || v.effectiveTo >= today);

// 전사HR 전용 서비스다. 조회 화면용 묶음은 package-view.ts가 만든다.
export class PolicyPackagePublisher {
  private readonly drafts: PolicyPackageDrafts;
  private readonly links: PolicyPackageLinks;
  constructor(private readonly keys: () => RecordKeys = helpdeskKeys) {
    this.drafts = new PolicyPackageDrafts(keys);
    this.links = new PolicyPackageLinks(keys);
  }

  // 게시 뒤 직원 검색이 다룰 전체 규정을 센다. 단독 규정과 다른 묶음도 합산한다.
  private async exceedsSearch(tx: Tx, c: Scope, id: string, candidates: Version[]) {
    const owned = tx
      .select({ id: policyDocumentOwners.documentId })
      .from(policyDocumentOwners)
      .where(
        and(eq(policyDocumentOwners.tenantId, c.tenant), eq(policyDocumentOwners.draftId, id)),
      );
    const others = await tx
      .select()
      .from(helpdeskVersions)
      .where(
        and(
          eq(helpdeskVersions.tenantId, c.tenant),
          eq(helpdeskVersions.status, "published"),
          sql`${helpdeskVersions.effectiveFrom}<=app_today() and (${helpdeskVersions.effectiveTo} is null or ${helpdeskVersions.effectiveTo}>=app_today())`,
          notInArray(helpdeskVersions.documentId, owned),
        ),
      )
      .limit(SEARCH_LIMITS.documents + 1);
    const all = [...others, ...candidates];
    if (all.length > SEARCH_LIMITS.documents) return true;
    const keys = this.keys();
    let bytes = 0;
    for (const v of all) {
      const content = contentOf(
        decryptRegulation(
          v.sealed,
          { tenant: c.tenant, document: v.documentId, version: v.id },
          keys,
        ),
      );
      bytes += Buffer.byteLength(JSON.stringify(content), "utf8");
      if (bytes > SEARCH_LIMITS.bytes) return true;
    }
    return false;
  }

  private async inspect(tx: Tx, c: Scope, s: Current) {
    const linked = await this.links.readLinkState(tx, s.id, s.revision);
    const { evaluation } = await this.drafts.readEvaluation(tx, s.id, s.revision);
    const issues: PolicyIssue[] = [];
    if (!linked.linked) return { issues: [{ code: "not_linked" as const }], evaluation, linked };
    if (!linked.documents.length) issues.push({ code: "no_searchable_document" });
    const versions = linked.documents.length
      ? await tx
          .select()
          .from(helpdeskVersions)
          .where(
            and(
              eq(helpdeskVersions.tenantId, c.tenant),
              inArray(
                helpdeskVersions.id,
                linked.documents.map((d) => d.versionId),
              ),
            ),
          )
      : [];
    if (versions.some((v) => v.status !== "draft")) issues.push({ code: "revision_already_used" });
    for (const d of linked.documents) {
      const v = versions.find((row) => row.id === d.versionId);
      if (!v || !effective(v, c.today))
        issues.push({ code: "document_not_effective", documentKey: d.key });
    }
    for (const item of evaluation.cases)
      if (
        item.expected.citations.some(
          (r) =>
            !linked.documents.some(
              (d) => d.key === r.documentKey && d.clauses.some((v) => v.key === r.clauseKey),
            ),
        )
      )
        issues.push({ code: "citation_not_linked", caseId: item.id });
    if (await this.exceedsSearch(tx, c, s.id, versions)) issues.push({ code: "search_capacity" });
    return { issues, evaluation, linked };
  }

  async check(tx: Tx, input: Target) {
    const c = await scope(tx);
    exact(input, ["draftId", "expectedRevision", "expectedSeq"]);
    const s = await current(tx, c, input);
    const { issues, evaluation } = await this.inspect(tx, c, s);
    const passed = issues.length === 0;
    await tx.transaction(async (sp) => {
      await recordAudit(sp, {
        action: "helpdesk.package.check",
        targetType: "policy-package",
        targetId: s.id,
        detail: { revision: s.revision, seq: s.seq, passed, issues: issues.length },
      });
      const [existing] = await sp.select().from(policyChecks).where(checkOf(c, s));
      if (passed && !existing)
        await sp.insert(policyChecks).values({
          draftId: s.id,
          revision: s.revision,
          stateSeq: s.seq,
          caseCount: evaluation.cases.length,
          checker: CHECKER,
          createdBy: c.actor,
        });
    });
    return { id: s.id, revision: s.revision, seq: s.seq, passed, issues };
  }

  // 한 문항씩만 확인한다. 전체 일괄 확인은 제공하지 않는다.
  async confirmCase(tx: Tx, input: Target & { caseId: string }) {
    const c = await scope(tx);
    exact(input, ["draftId", "expectedRevision", "expectedSeq", "caseId"]);
    const s = await current(tx, c, input);
    const [check] = await tx.select().from(policyChecks).where(checkOf(c, s));
    if (!check) throw stateError("정합성 검사를 먼저 통과해야 합니다.");
    const { evaluation } = await this.drafts.readEvaluation(tx, s.id, s.revision);
    const caseIndex = evaluation.cases.findIndex((item) => item.id === input.caseId);
    if (caseIndex < 0) throw notFound();
    const confirmed = await reviewsOf(tx, c, s);
    const reused = confirmed.has(caseIndex);
    if (!reused)
      await tx.transaction(async (sp) => {
        await recordAudit(sp, {
          action: "helpdesk.package.case.confirm",
          targetType: "policy-package",
          targetId: s.id,
          detail: { revision: s.revision, seq: s.seq, index: caseIndex },
        });
        await sp.insert(policyCaseReviews).values({
          draftId: s.id,
          revision: s.revision,
          stateSeq: s.seq,
          checker: CHECKER,
          caseIndex,
          createdBy: c.actor,
        });
      });
    const done = confirmed.size + (reused ? 0 : 1);
    return { confirmed: done, total: evaluation.cases.length, reused };
  }

  private async replay(
    tx: Tx,
    c: Scope,
    input: { draftId: string; expectedSeq: number; requestId: string },
    same: (event: typeof policyEvents.$inferSelect) => boolean,
  ) {
    const [event] = await tx
      .select()
      .from(policyEvents)
      .where(
        and(
          eq(policyEvents.tenantId, c.tenant),
          eq(policyEvents.createdBy, c.actor),
          eq(policyEvents.requestId, idOf(input.requestId)),
        ),
      );
    if (!event) return null;
    if (
      event.draftId !== idOf(input.draftId) ||
      event.seq !== input.expectedSeq + 1 ||
      !same(event)
    )
      throw conflict();
    return { id: event.draftId, revision: event.revision, seq: event.seq, reused: true };
  }

  private async transition(
    sp: Tx,
    c: Scope,
    status: "published" | "stopped",
    versions: { id: string; documentId: string; number: number }[],
  ) {
    const now = new Date();
    for (const v of versions) {
      await recordAudit(sp, {
        action: status === "published" ? "helpdesk.regulation.publish" : "helpdesk.regulation.stop",
        targetType: "regulation",
        targetId: v.id,
        detail: { documentId: v.documentId, number: v.number },
      });
      await sp
        .update(helpdeskVersions)
        .set(
          status === "published"
            ? { status, publishedBy: c.actor, publishedAt: now }
            : { status, stoppedBy: c.actor, stoppedAt: now },
        )
        .where(and(eq(helpdeskVersions.tenantId, c.tenant), eq(helpdeskVersions.id, v.id)));
    }
  }

  async publish(tx: Tx, input: Target & { requestId: string }) {
    const c = await scope(tx);
    exact(input, ["draftId", "expectedRevision", "expectedSeq", "requestId"]);
    const requestId = idOf(input.requestId);
    revisionOf(input.expectedSeq);
    const replayed = await this.replay(
      tx,
      c,
      input,
      (e) => e.kind === "publish" && e.revision === input.expectedRevision,
    );
    if (replayed) return replayed;
    const s = await current(tx, c, input);
    const { issues, evaluation, linked } = await this.inspect(tx, c, s);
    if (issues.length) throw stateError("정합성 검사를 다시 실행해 문제를 확인하세요.");
    const [check] = await tx.select().from(policyChecks).where(checkOf(c, s));
    const confirmed = await reviewsOf(tx, c, s);
    if (!check || check.caseCount !== evaluation.cases.length)
      throw stateError("정합성 검사를 먼저 통과해야 합니다.");
    if (evaluation.cases.some((_, i) => !confirmed.has(i)))
      throw stateError("모든 문항의 기대답을 확인한 뒤 게시하세요.");
    const seq = s.seq + 1;
    return tx.transaction(async (sp) => {
      const previous = await publishedVersions(sp, c, s.id);
      const next = await sp
        .select({
          id: helpdeskVersions.id,
          documentId: helpdeskVersions.documentId,
          number: helpdeskVersions.number,
        })
        .from(helpdeskVersions)
        .where(
          and(
            eq(helpdeskVersions.tenantId, c.tenant),
            inArray(
              helpdeskVersions.id,
              linked.documents.map((d) => d.versionId),
            ),
          ),
        );
      await sp.insert(policyEvents).values({
        draftId: s.id,
        seq,
        kind: "publish",
        revision: s.revision,
        requestId,
        createdBy: c.actor,
      });
      // 같은 문서의 시행기간이 겹치지 않도록 이전 판을 먼저 내린다. 실패하면 모두 되돌린다.
      await this.transition(sp, c, "stopped", previous);
      await this.transition(sp, c, "published", next);
      await recordAudit(sp, {
        action: "helpdesk.package.publish",
        targetType: "policy-package",
        targetId: s.id,
        detail: {
          revision: s.revision,
          seq,
          published: next.length,
          stopped: previous.length,
          cases: evaluation.cases.length,
        },
      });
      return { id: s.id, revision: s.revision, seq, reused: false };
    });
  }

  // 긴급 중단은 검사·확인을 기다리지 않고 암호문도 열지 않는다. documentId가 null이면 전체 중단이다.
  async stop(
    tx: Tx,
    input: { draftId: string; documentId: string | null; expectedSeq: number; requestId: string },
  ) {
    const c = await scope(tx);
    exact(input, ["draftId", "documentId", "expectedSeq", "requestId"]);
    const requestId = idOf(input.requestId),
      documentId = input.documentId === null ? null : idOf(input.documentId),
      kind = documentId ? ("stop_document" as const) : ("stop_all" as const);
    revisionOf(input.expectedSeq);
    const replayed = await this.replay(
      tx,
      c,
      input,
      (e) => e.kind === kind && e.documentId === documentId,
    );
    if (replayed) return replayed;
    const row = await draft(tx, c, input.draftId);
    if (((await lastEvent(tx, c, row.id))?.seq ?? 0) !== input.expectedSeq) throw conflict();
    const published = await lastEvent(tx, c, row.id, "publish");
    const targets = (await publishedVersions(tx, c, row.id)).filter(
      (v) => !documentId || v.documentId === documentId,
    );
    if (!published || !targets.length) throw stateError("게시 중인 규정이 없습니다.");
    const seq = input.expectedSeq + 1;
    return tx.transaction(async (sp) => {
      await sp.insert(policyEvents).values({
        draftId: row.id,
        seq,
        kind,
        revision: published.revision,
        documentId,
        requestId,
        createdBy: c.actor,
      });
      await this.transition(sp, c, "stopped", targets);
      await recordAudit(sp, {
        action: "helpdesk.package.stop",
        targetType: "policy-package",
        targetId: row.id,
        detail: { revision: published.revision, seq, stopped: targets.length },
      });
      return { id: row.id, revision: published.revision, seq, reused: false };
    });
  }

  // 긴급 중단에 필요한 값이다. 보호 자료나 키에 문제가 있어도 읽을 수 있도록 복호화하지 않는다.
  async readPublication(tx: Tx, draftId: string) {
    const c = await scope(tx);
    const row = await draft(tx, c, draftId);
    const last = await lastEvent(tx, c, row.id),
      publish = await lastEvent(tx, c, row.id, "publish");
    const live = await publishedVersions(tx, c, row.id);
    const [set] = publish
      ? await tx
          .select({ documentCount: policyLinkSets.documentCount })
          .from(policyLinkSets)
          .where(
            and(
              eq(policyLinkSets.tenantId, c.tenant),
              eq(policyLinkSets.draftId, row.id),
              eq(policyLinkSets.revision, publish.revision),
            ),
          )
      : [];
    await recordAudit(tx, {
      action: "helpdesk.package.publication.view",
      targetType: "policy-package",
      targetId: row.id,
      detail: { revision: row.revision, seq: last?.seq ?? 0 },
    });
    return {
      id: row.id,
      revision: row.revision,
      seq: last?.seq ?? 0,
      published: publish
        ? {
            revision: publish.revision,
            status: !live.length
              ? ("stopped" as const)
              : live.length === set?.documentCount
                ? ("published" as const)
                : ("partially_stopped" as const),
            // 게시 뒤 중단이 있었다면 당시 확인은 기록으로만 남고 현재 기준으로는 재검토 대상이다.
            review:
              last?.seq === publish.seq ? ("confirmed" as const) : ("review_required" as const),
            // 게시 중이어도 시행기간이 끝나면 직원 검색에서 빠진다.
            documents: live.map((v) => ({
              documentId: v.documentId,
              effective: effective(v, c.today),
            })),
          }
        : null,
    };
  }

  async readState(tx: Tx, draftId: string) {
    const { published, ...s } = await this.readPublication(tx, draftId);
    const c = await scope(tx);
    const [check] = await tx.select().from(policyChecks).where(checkOf(c, s));
    const confirmed = await reviewsOf(tx, c, s);
    const [used] = await tx
      .select({ id: helpdeskVersions.id })
      .from(policyLinkDocuments)
      .innerJoin(
        helpdeskVersions,
        and(
          eq(helpdeskVersions.tenantId, policyLinkDocuments.tenantId),
          eq(helpdeskVersions.id, policyLinkDocuments.versionId),
        ),
      )
      .where(
        and(
          eq(policyLinkDocuments.tenantId, c.tenant),
          eq(policyLinkDocuments.draftId, s.id),
          eq(policyLinkDocuments.revision, s.revision),
          sql`${helpdeskVersions.status}<>'draft'`,
        ),
      )
      .limit(1);
    // 이미 게시했던 판은 다시 게시할 수 없으므로 후보로 보여 주지 않는다.
    if (used) return { ...s, published, candidate: null };
    const { evaluation } = await this.drafts.readEvaluation(tx, s.id, s.revision);
    return {
      ...s,
      published,
      candidate: {
        revision: s.revision,
        // 이 순번에서 통과한 적이 있다는 뜻이다. 날짜와 검색 상한은 게시할 때 다시 검사한다.
        checked: !!check,
        cases: evaluation.cases.map((item, i) => ({ id: item.id, confirmed: confirmed.has(i) })),
      },
    };
  }
}
export const policyPackagePublisher = new PolicyPackagePublisher();
