import { and, desc, eq, or, sql } from "drizzle-orm";
import { helpdeskKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudit } from "@/modules/auth";
import { decryptPolicyBundle, decryptRegulation } from "./crypto";
import { contentOf, HELP_DESK_LIMITS, HelpdeskError, idOf, notFound, plainText } from "./fields";
import { PolicyPackageDrafts, summaryOf } from "./package-drafts";
import { PolicyPackageLinks } from "./package-links";
import { PolicyPackagePublisher } from "./package-publish";
import { policyBundleVersions } from "./package-schema";
import { policyEvents } from "./publish-schema";
import { helpdeskVersions } from "./schema";

const FILTERS = ["all", "published", "draft", "review"] as const;
export type PackageFilter = (typeof FILTERS)[number];
type ListRow = {
  id: string;
  revision: number;
  updated: string;
  seq: number;
  published_revision: number | null;
  published_seq: number | null;
  live: number;
  documents: number;
};
const pageOf = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000)
    throw new HelpdeskError("INPUT", "목록 페이지를 확인하세요.");
  return value;
};
async function scope(tx: Tx) {
  await lockTimeline(tx);
  const { rows } = await tx.execute(
    sql`select app_tenant_id() as tenant,app_helpdesk_package_manager() as ok`,
  );
  const c = rows[0] as { tenant: string; ok: boolean };
  if (!c.ok) throw notFound();
  return c.tenant;
}

// 관리 화면용 조회와 검사 시작을 묶는다. 저장·게시 규칙은 각 서비스가 그대로 판정한다.
export class PolicyPackageViews {
  private readonly drafts: PolicyPackageDrafts;
  private readonly links: PolicyPackageLinks;
  private readonly publisher: PolicyPackagePublisher;
  constructor(private readonly keys: () => RecordKeys = helpdeskKeys) {
    this.drafts = new PolicyPackageDrafts(keys);
    this.links = new PolicyPackageLinks(keys);
    this.publisher = new PolicyPackagePublisher(keys);
  }

  // 보호 자료를 열 수 없는 묶음도 목록에서 사라지면 중단할 수 없으므로 이름만 비워 돌려준다.
  private readable<T>(fn: (keys: RecordKeys) => T): T | null {
    try {
      return fn(this.keys());
    } catch {
      return null;
    }
  }

  async list(tx: Tx, input: { page: number; filter: string }) {
    const tenant = await scope(tx);
    const page = pageOf(input.page);
    if (!FILTERS.includes(input.filter as PackageFilter))
      throw new HelpdeskError("INPUT", "목록 상태를 확인하세요.");
    // 회사별 묶음은 최대 50개다. 상태를 모두 계산한 뒤 거르고, 이름은 보이는 쪽만 연다.
    const { rows } = await tx.execute(sql`
      select d.id,d.revision,coalesce(e.seq,0)::int as seq,p.revision as published_revision,p.seq as published_seq,
        greatest(b.created_at,e.created_at) as updated,
        (select count(*)::int from helpdesk_policy_document_owners o join helpdesk_versions v on v.tenant_id=o.tenant_id and v.document_id=o.document_id
          where o.tenant_id=d.tenant_id and o.draft_id=d.id and v.status='published') as live,
        coalesce((select s.document_count from helpdesk_policy_link_sets s where s.tenant_id=d.tenant_id and s.draft_id=d.id and s.revision=p.revision),0)::int as documents
      from helpdesk_policy_drafts d
      join helpdesk_policy_bundle_versions b on b.tenant_id=d.tenant_id and b.draft_id=d.id and b.revision=d.revision
      left join lateral (select x.seq,x.created_at from helpdesk_policy_events x where x.tenant_id=d.tenant_id and x.draft_id=d.id order by x.seq desc limit 1) e on true
      left join lateral (select x.seq,x.revision from helpdesk_policy_events x where x.tenant_id=d.tenant_id and x.draft_id=d.id and x.kind='publish' order by x.seq desc limit 1) p on true
      where d.tenant_id=${tenant}::uuid
      order by updated desc,d.id`);
    const all = (rows as ListRow[])
      .map((row) => ({
        row,
        published:
          row.published_revision === null
            ? null
            : {
                revision: row.published_revision,
                status: !row.live
                  ? ("stopped" as const)
                  : row.live === row.documents
                    ? ("published" as const)
                    : ("partially_stopped" as const),
                review:
                  row.seq === row.published_seq
                    ? ("confirmed" as const)
                    : ("review_required" as const),
              },
        // 게시한 적 없는 최신 판이 있으면 확인하거나 게시할 초안이 남아 있다.
        draft: row.published_revision !== row.revision,
      }))
      .filter(({ published, draft }) =>
        input.filter === "published"
          ? !!published && published.status !== "stopped"
          : input.filter === "draft"
            ? draft
            : input.filter === "review"
              ? published?.review === "review_required"
              : true,
      );
    const start = (page - 1) * HELP_DESK_LIMITS.pageSize;
    const shown = all.slice(start, start + HELP_DESK_LIMITS.pageSize);
    const bundles = shown.length
      ? await tx
          .select()
          .from(policyBundleVersions)
          .where(
            and(
              eq(policyBundleVersions.tenantId, tenant),
              or(
                ...shown.map(({ row }) =>
                  and(
                    eq(policyBundleVersions.draftId, row.id),
                    eq(policyBundleVersions.revision, row.revision),
                  ),
                ),
              ),
            ),
          )
      : [];
    const items = shown.map((item) => ({
      id: item.row.id,
      displayName: this.readable((keys) => {
        const b = bundles.find((v) => v.draftId === item.row.id);
        if (!b) throw notFound();
        const at = { tenant, document: b.draftId, version: String(b.revision) };
        const { displayName } = decryptPolicyBundle(b.sealed, at, keys) as { displayName: unknown };
        return plainText(displayName, 100);
      }),
      revision: item.row.revision,
      published: item.published,
      draft: item.draft,
      updatedAt: new Date(item.row.updated).toISOString(),
    }));
    await recordAudit(tx, {
      action: "helpdesk.package.list",
      targetType: "policy-package",
      detail: { page, count: items.length },
    });
    // 직접 작성한 묶음에 넣을 현재 회사 식별자다. 다른 회사 값은 저장할 때 거부한다.
    return { tenantId: tenant, page, items, hasMore: all.length > start + items.length };
  }

  // 중단에 필요한 값은 복호화 없이 읽고, 문서 제목은 열 수 있을 때만 덧붙인다.
  async state(tx: Tx, id: string) {
    const tenant = await scope(tx);
    const { published, ...rest } = await this.publisher.readPublication(tx, id);
    if (!published) return { ...rest, published };
    const rows = await tx
      .select()
      .from(helpdeskVersions)
      .where(
        and(
          eq(helpdeskVersions.tenantId, tenant),
          eq(helpdeskVersions.status, "published"),
          sql`${helpdeskVersions.documentId} in (select o.document_id from helpdesk_policy_document_owners o where o.tenant_id=${tenant}::uuid and o.draft_id=${rest.id}::uuid)`,
        ),
      );
    return {
      ...rest,
      published: {
        ...published,
        documents: published.documents.map((d) => {
          const row = rows.find((v) => v.documentId === d.documentId);
          return {
            ...d,
            title: row
              ? this.readable(
                  (keys) =>
                    contentOf(
                      decryptRegulation(
                        row.sealed,
                        { tenant, document: row.documentId, version: row.id },
                        keys,
                      ),
                    ).title,
                )
              : null,
          };
        }),
      },
    };
  }

  // 화면에는 안정key를 내려 주지 않는다. 편집에 필요한 전체 내용은 edit가 따로 돌려준다.
  async bundle(tx: Tx, id: string, revision?: number) {
    const value = await this.drafts.readBundle(tx, id, revision);
    return {
      id: value.id,
      revision: value.revision,
      currentRevision: value.currentRevision,
      displayName: value.displayName,
      documents: value.bundle.documents.map(({ key: _, clauses, ...d }) => ({
        ...d,
        clauses: clauses.map(({ name, body }) => ({ name, body })),
      })),
    };
  }

  async edit(tx: Tx, id: string) {
    const bundle = await this.drafts.readBundle(tx, id);
    const { evaluation } = await this.drafts.readEvaluation(tx, id);
    return {
      id: bundle.id,
      revision: bundle.revision,
      displayName: bundle.displayName,
      bundle: bundle.bundle,
      evaluation,
    };
  }

  // 목록에는 질문 요약만 보낸다. 기대답과 이전 대화는 한 문항씩 열어 본다.
  async cases(tx: Tx, id: string) {
    const state = await this.publisher.readState(tx, id);
    const { evaluation } = await this.drafts.readEvaluation(tx, id, state.revision);
    return {
      id: state.id,
      revision: state.revision,
      seq: state.seq,
      purpose: evaluation.purpose,
      checked: state.candidate?.checked ?? false,
      // 이미 게시했던 판은 다시 확인하지 않는다.
      reviewable: state.candidate !== null,
      cases: evaluation.cases.map((item, i) => ({
        id: item.id,
        summary: summaryOf(item.question),
        route: item.expected.route,
        confirmed: state.candidate?.cases[i].confirmed ?? false,
      })),
    };
  }

  async readCase(tx: Tx, id: string, revision: number, caseId: string) {
    const { evaluation } = await this.drafts.readEvaluation(tx, id, revision);
    const item = evaluation.cases.find((v) => v.id === caseId);
    if (!item) throw notFound();
    const { bundle } = await this.drafts.readBundle(tx, id, revision);
    const { citations, ...expected } = item.expected;
    return {
      ...item,
      expected,
      sources: citations.map((r) => {
        const d = bundle.documents.find((v) => v.key === r.documentKey);
        const clause = d?.clauses.find((v) => v.key === r.clauseKey);
        if (!d || !clause) throw notFound();
        return {
          title: d.title,
          kind: d.kind,
          source: d.source,
          reviewedOn: d.reviewedOn,
          applicability: d.applicability,
          effectiveFrom: d.effectiveFrom,
          effectiveTo: d.effectiveTo,
          name: clause.name,
          body: clause.body,
        };
      }),
    };
  }

  // 검사에는 실제 규정 초안과의 연결이 필요하다. 연결하지 않은 판이면 같은 트랜잭션에서 먼저 연결한다.
  async check(
    tx: Tx,
    input: { draftId: string; expectedRevision: number; expectedSeq: number; requestId: string },
  ) {
    const { requestId, ...target } = input;
    idOf(requestId);
    const linked = await this.links.readLinkState(tx, target.draftId);
    if (!linked.linked)
      await this.links.linkDraft(tx, {
        draftId: target.draftId,
        expectedRevision: target.expectedRevision,
        requestId,
      });
    const { issues, ...result } = await this.publisher.check(tx, target);
    if (!issues.length) return { ...result, issues: [] };
    const { bundle } = await this.drafts.readBundle(tx, target.draftId, result.revision);
    const { evaluation } = await this.drafts.readEvaluation(tx, target.draftId, result.revision);
    return {
      ...result,
      issues: issues.map((issue) => ({
        code: issue.code,
        // 내부 식별자 대신 사람이 찾을 수 있는 이름과 순서를 돌려준다.
        title: bundle.documents.find((d) => d.key === issue.documentKey)?.title ?? null,
        caseNumber: issue.caseId
          ? evaluation.cases.findIndex((item) => item.id === issue.caseId) + 1
          : null,
      })),
    };
  }

  async history(tx: Tx, id: string, value: number) {
    const tenant = await scope(tx);
    const page = pageOf(value),
      size = HELP_DESK_LIMITS.pageSize;
    const { id: draftId, published } = await this.publisher.readPublication(tx, id);
    const versions = await tx
      .select({
        revision: policyBundleVersions.revision,
        createdAt: policyBundleVersions.createdAt,
      })
      .from(policyBundleVersions)
      .where(
        and(eq(policyBundleVersions.tenantId, tenant), eq(policyBundleVersions.draftId, draftId)),
      )
      .orderBy(desc(policyBundleVersions.revision))
      .limit(size + 1)
      .offset((page - 1) * size);
    const events = await tx
      .select({
        seq: policyEvents.seq,
        kind: policyEvents.kind,
        revision: policyEvents.revision,
        createdAt: policyEvents.createdAt,
      })
      .from(policyEvents)
      .where(and(eq(policyEvents.tenantId, tenant), eq(policyEvents.draftId, draftId)))
      .orderBy(desc(policyEvents.seq))
      .limit(size + 1)
      .offset((page - 1) * size);
    const iso = <T extends { createdAt: Date }>(row: T) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    });
    return {
      page,
      publishedRevision: published?.revision ?? null,
      versions: versions.slice(0, size).map(iso),
      events: events.slice(0, size).map(iso),
      hasMore: versions.length > size || events.length > size,
    };
  }
}
export const policyPackageViews = new PolicyPackageViews();
