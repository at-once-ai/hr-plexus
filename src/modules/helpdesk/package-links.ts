import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { helpdeskKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { currentActor, recordAudit } from "@/modules/auth";
import {
  decryptPolicyBundle,
  decryptPolicyLinkManifest,
  decryptRegulation,
  encryptPolicyLinkManifest,
  encryptRegulation,
} from "./crypto";
import { conflict, contentOf, HelpdeskError, idOf, notFound, revisionOf, UUID } from "./fields";
import {
  policyClauseRegistry,
  policyDocumentOwners,
  policyLinkDocuments,
  policyLinkRequests,
  policyLinkSets,
} from "./link-schema";
import { policyBundleVersions, policyDrafts } from "./package-schema";
import { POLICY_PACKAGE_LIMITS, type PolicyPackage, policyBundleContentOf } from "./policy-package";
import { helpdeskDocuments, helpdeskVersions } from "./schema";

type Draft = typeof policyDrafts.$inferSelect;
type LinkSet = typeof policyLinkSets.$inferSelect;
type Doc = PolicyPackage["bundle"]["documents"][number];
type ManifestDocument = {
  index: number;
  documentId: string;
  versionId: string;
  kind: "company" | "law_reference";
  source: string;
  reviewedOn: string | null;
  applicability: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  clauses: { key: string; id: string }[];
};
type Manifest = {
  format: 1;
  owners: { key: string; documentId: string }[];
  documents: ManifestDocument[];
};
const inputError = () => new HelpdeskError("INPUT", "규정 연결 입력을 확인하세요.");
const protectedError = () =>
  new HelpdeskError("CRYPTO", "규정 연결 보호 정보를 처리할 수 없습니다.");
function exact(value: unknown, keys: string[], error = protectedError) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(value, k))
  )
    throw error();
}
const at = (tenant: string, id: string, revision: number) => ({
  tenant,
  document: id,
  version: String(revision),
});
function meta(d: Doc) {
  return {
    kind: d.kind,
    source: d.source,
    reviewedOn: d.reviewedOn,
    applicability: d.applicability,
    effectiveFrom: d.effectiveFrom,
    effectiveTo: d.effectiveTo,
  };
}
// 직원이 읽을 수 있는 규정판에 함께 봉인하는 출처다. 안정key와 묶음 식별정보는 넣지 않는다.
const referenceOf = (d: Doc) => ({
  kind: d.kind,
  source: d.source,
  reviewedOn: d.reviewedOn,
  applicability: d.applicability,
});
async function scope(tx: Tx, keyTool = false) {
  await lockTimeline(tx);
  if (keyTool && (await currentActor(tx))?.kind !== "system") throw notFound();
  const { rows } = await tx.execute(sql`select app_tenant_id() as tenant,app_user_id() as actor,
    case when ${keyTool} then app_is_system() and app_actor_ok() else app_helpdesk_package_manager() end as ok`);
  const c = rows[0] as { tenant: string; actor: string; ok: boolean };
  if (!c.ok || !c.tenant || (!keyTool && !c.actor)) throw notFound();
  return c;
}
async function draft(tx: Tx, tenant: string, id: string) {
  const [row] = await tx
    .select()
    .from(policyDrafts)
    .where(and(eq(policyDrafts.tenantId, tenant), eq(policyDrafts.id, idOf(id))));
  if (!row) throw notFound();
  return row;
}
const whereSet = (tenant: string, id: string, revision: number) =>
  and(
    eq(policyLinkSets.tenantId, tenant),
    eq(policyLinkSets.draftId, id),
    eq(policyLinkSets.revision, revision),
  );

// 전사HR 내부 연결만 제공한다. 연결 직후 규정은 draft이며 게시와 중단은 package-publish.ts가 맡는다.
export class PolicyPackageLinks {
  constructor(private readonly keys: () => RecordKeys = helpdeskKeys) {}

  private async source(tx: Tx, row: Draft, revision: number, keys: RecordKeys) {
    const [b] = await tx
      .select()
      .from(policyBundleVersions)
      .where(
        and(
          eq(policyBundleVersions.tenantId, row.tenantId),
          eq(policyBundleVersions.draftId, row.id),
          eq(policyBundleVersions.revision, revision),
        ),
      );
    if (!b) throw notFound();
    try {
      const value = decryptPolicyBundle(b.sealed, at(row.tenantId, row.id, revision), keys) as {
        schemaVersion: number;
        tenantId: string;
        displayName: string;
        bundle: unknown;
      };
      exact(value, ["schemaVersion", "tenantId", "displayName", "bundle"]);
      if (value.schemaVersion !== 1 || value.tenantId !== row.tenantId) throw protectedError();
      return policyBundleContentOf(value.bundle);
    } catch {
      throw protectedError();
    }
  }

  private async load(tx: Tx, row: Draft, link: LinkSet, keys: RecordKeys) {
    try {
      const bundle = await this.source(tx, row, link.revision, keys);
      const manifest = decryptPolicyLinkManifest(
        link.sealed,
        at(row.tenantId, row.id, link.revision),
        keys,
      ) as Manifest;
      exact(manifest, ["format", "owners", "documents"]);
      if (
        manifest.format !== 1 ||
        !Array.isArray(manifest.owners) ||
        !Array.isArray(manifest.documents) ||
        manifest.documents.length !== link.documentCount
      )
        throw protectedError();
      const ownerKeys = new Set<string>(),
        ownerIds = new Set<string>();
      for (const o of manifest.owners) {
        exact(o, ["key", "documentId"]);
        if (
          typeof o.key !== "string" ||
          !/^[a-z][a-z0-9_-]{0,49}$/.test(o.key) ||
          !UUID.test(o.documentId) ||
          ownerKeys.has(o.key) ||
          ownerIds.has(o.documentId)
        )
          throw protectedError();
        ownerKeys.add(o.key);
        ownerIds.add(o.documentId);
      }
      const owners = manifest.owners.length
        ? await tx
            .select()
            .from(policyDocumentOwners)
            .where(
              and(
                eq(policyDocumentOwners.tenantId, row.tenantId),
                eq(policyDocumentOwners.draftId, row.id),
                inArray(policyDocumentOwners.documentId, [...ownerIds]),
              ),
            )
        : [];
      if (owners.length !== manifest.owners.length) throw protectedError();
      const realDocuments = bundle.documents
        .map((d, index) => ({ d, index }))
        .filter(({ d }) => d.kind !== "template");
      if (realDocuments.length !== link.documentCount) throw protectedError();
      const indices = new Set<number>(),
        versionIds = new Set<string>(),
        clauseIds = new Set<string>();
      for (const d of manifest.documents) {
        exact(d, [
          "index",
          "documentId",
          "versionId",
          "kind",
          "source",
          "reviewedOn",
          "applicability",
          "effectiveFrom",
          "effectiveTo",
          "clauses",
        ]);
        const source = realDocuments.find((s) => s.index === d.index)?.d;
        if (
          !source ||
          indices.has(d.index) ||
          !UUID.test(d.documentId) ||
          !UUID.test(d.versionId) ||
          versionIds.has(d.versionId) ||
          !Array.isArray(d.clauses) ||
          d.clauses.length !== source.clauses.length
        )
          throw protectedError();
        if (manifest.owners.find((o) => o.key === source.key)?.documentId !== d.documentId)
          throw protectedError();
        const { index: _, documentId: __, versionId: ___, clauses: ____, ...metadata } = d;
        if (JSON.stringify(metadata) !== JSON.stringify(meta(source))) throw protectedError();
        indices.add(d.index);
        versionIds.add(d.versionId);
        d.clauses.forEach((c, i) => {
          exact(c, ["key", "id"]);
          if (c.key !== source.clauses[i].key || !UUID.test(c.id) || clauseIds.has(c.id))
            throw protectedError();
          clauseIds.add(c.id);
        });
      }
      if (clauseIds.size !== link.clauseCount) throw protectedError();
      const docs = await tx
        .select()
        .from(policyLinkDocuments)
        .where(
          and(
            eq(policyLinkDocuments.tenantId, row.tenantId),
            eq(policyLinkDocuments.draftId, row.id),
            eq(policyLinkDocuments.revision, link.revision),
          ),
        )
        .limit(11);
      const clauses = versionIds.size
        ? await tx
            .select()
            .from(policyClauseRegistry)
            .where(
              and(
                eq(policyClauseRegistry.tenantId, row.tenantId),
                inArray(policyClauseRegistry.versionId, [...versionIds]),
              ),
            )
            .limit(1001)
        : [];
      const versions = versionIds.size
        ? await tx
            .select()
            .from(helpdeskVersions)
            .where(
              and(
                eq(helpdeskVersions.tenantId, row.tenantId),
                inArray(helpdeskVersions.id, [...versionIds]),
              ),
            )
            .limit(11)
        : [];
      if (
        docs.length !== link.documentCount ||
        clauses.length !== link.clauseCount ||
        versions.length !== link.documentCount
      )
        throw protectedError();
      for (const d of manifest.documents) {
        const mapped = docs.find((r) => r.documentIndex === d.index),
          version = versions.find((r) => r.id === d.versionId),
          source = bundle.documents[d.index];
        if (
          !mapped ||
          !version ||
          mapped.documentId !== d.documentId ||
          mapped.versionId !== d.versionId ||
          mapped.kind !== d.kind ||
          mapped.clauseCount !== d.clauses.length ||
          version.documentId !== d.documentId ||
          version.clauseCount !== d.clauses.length ||
          version.effectiveFrom !== source.effectiveFrom ||
          version.effectiveTo !== source.effectiveTo ||
          mapped.writeTransactionId !== link.writeTransactionId ||
          version.writeTransactionId !== link.writeTransactionId
        )
          throw protectedError();
        const raw = decryptRegulation(
          version.sealed,
          { tenant: row.tenantId, document: d.documentId, version: d.versionId },
          keys,
        );
        exact(raw, ["title", "clauses", "reference"]);
        const content = contentOf(raw);
        const expected = {
          title: source.title,
          clauses: source.clauses.map((c, i) => ({
            id: d.clauses[i].id,
            name: c.name,
            body: c.body,
          })),
          reference: referenceOf(source),
        };
        if (JSON.stringify(content) !== JSON.stringify(expected)) throw protectedError();
        for (const [i, c] of d.clauses.entries()) {
          const registered = clauses.find(
            (r) => r.versionId === d.versionId && r.clauseIndex === i,
          );
          if (
            !registered ||
            registered.clauseId !== c.id ||
            registered.writeTransactionId !== link.writeTransactionId
          )
            throw protectedError();
        }
      }
      return { bundle, manifest };
    } catch {
      throw protectedError();
    }
  }

  async linkDraft(tx: Tx, input: { draftId: string; expectedRevision: number; requestId: string }) {
    const c = await scope(tx);
    exact(input, ["draftId", "expectedRevision", "requestId"], inputError);
    const id = idOf(input.draftId),
      requestId = idOf(input.requestId);
    revisionOf(input.expectedRevision);
    if (input.expectedRevision < 1) throw inputError();
    const [previous] = await tx
      .select()
      .from(policyLinkRequests)
      .where(
        and(
          eq(policyLinkRequests.tenantId, c.tenant),
          eq(policyLinkRequests.actorId, c.actor),
          eq(policyLinkRequests.requestId, requestId),
        ),
      );
    if (previous) {
      if (previous.draftId !== id || previous.revision !== input.expectedRevision) throw conflict();
      return {
        id,
        revision: previous.revision,
        linked: true as const,
        publishable: false as const,
        reused: true,
      };
    }
    const row = await draft(tx, c.tenant, id),
      revision = input.expectedRevision;
    if (row.revision !== revision) throw conflict();
    const [existing] = await tx
      .select()
      .from(policyLinkSets)
      .where(whereSet(c.tenant, id, revision));
    if (existing)
      throw new HelpdeskError(
        "CONFLICT",
        "이미 연결된 초안입니다. 기존 요청 또는 연결 상태를 확인하세요.",
      );
    const keys = this.keys();
    return tx.transaction(async (sp) => {
      const bundle = await this.source(sp, row, revision, keys);
      const [last] = await sp
        .select()
        .from(policyLinkSets)
        .where(and(eq(policyLinkSets.tenantId, c.tenant), eq(policyLinkSets.draftId, id)))
        .orderBy(desc(policyLinkSets.revision))
        .limit(1);
      const owners = last ? [...(await this.load(sp, row, last, keys)).manifest.owners] : [];
      const documents: ManifestDocument[] = [];
      for (const [index, source] of bundle.documents.entries()) {
        if (source.kind === "template") continue;
        let owner = owners.find((o) => o.key === source.key);
        if (!owner) {
          owner = { key: source.key, documentId: randomUUID() };
          await sp.insert(helpdeskDocuments).values({ id: owner.documentId, createdBy: c.actor });
          await sp
            .insert(policyDocumentOwners)
            .values({ draftId: id, documentId: owner.documentId, createdBy: c.actor });
          owners.push(owner);
        }
        const [lastVersion] = await sp
          .select({ number: helpdeskVersions.number })
          .from(helpdeskVersions)
          .where(
            and(
              eq(helpdeskVersions.tenantId, c.tenant),
              eq(helpdeskVersions.documentId, owner.documentId),
            ),
          )
          .orderBy(desc(helpdeskVersions.number))
          .limit(1);
        const number = (lastVersion?.number ?? 0) + 1;
        if (number >= 2_000_000_000)
          throw new HelpdeskError("LIMIT", "규정 판 한도에 도달했습니다.");
        const versionId = randomUUID(),
          clauses = source.clauses.map((s) => ({ id: randomUUID(), name: s.name, body: s.body }));
        await recordAudit(sp, {
          action: "helpdesk.regulation.draft",
          targetType: "regulation",
          targetId: versionId,
          detail: { documentId: owner.documentId, number, clauses: clauses.length },
        });
        await sp.insert(helpdeskVersions).values({
          id: versionId,
          documentId: owner.documentId,
          number,
          effectiveFrom: source.effectiveFrom,
          effectiveTo: source.effectiveTo,
          clauseCount: clauses.length,
          createdBy: c.actor,
          sealed: encryptRegulation(
            { title: source.title, clauses, reference: referenceOf(source) },
            { tenant: c.tenant, document: owner.documentId, version: versionId },
            keys,
          ),
        });
        documents.push({
          index,
          documentId: owner.documentId,
          versionId,
          ...meta(source),
          kind: source.kind,
          clauses: clauses.map((clause, i) => ({ key: source.clauses[i].key, id: clause.id })),
        });
      }
      const manifest: Manifest = { format: 1, owners, documents };
      if (Buffer.byteLength(JSON.stringify(manifest), "utf8") > POLICY_PACKAGE_LIMITS.bytes)
        throw new HelpdeskError("LIMIT", "규정 연결 이력의 보호 용량을 넘었습니다.");
      const clauseCount = documents.reduce((n, d) => n + d.clauses.length, 0);
      await sp.insert(policyLinkSets).values({
        draftId: id,
        revision,
        documentCount: documents.length,
        clauseCount,
        createdBy: c.actor,
        sealed: encryptPolicyLinkManifest(manifest, at(c.tenant, id, revision), keys),
      });
      for (const d of documents) {
        await sp.insert(policyLinkDocuments).values({
          draftId: id,
          revision,
          documentIndex: d.index,
          documentId: d.documentId,
          versionId: d.versionId,
          kind: d.kind,
          clauseCount: d.clauses.length,
          createdBy: c.actor,
        });
        await sp.insert(policyClauseRegistry).values(
          d.clauses.map((clause, clauseIndex) => ({
            versionId: d.versionId,
            clauseId: clause.id,
            clauseIndex,
            createdBy: c.actor,
          })),
        );
      }
      await recordAudit(sp, {
        action: "helpdesk.package.links.create",
        targetType: "policy-package",
        targetId: id,
        detail: { revision, documents: documents.length, clauses: clauseCount },
      });
      await sp
        .insert(policyLinkRequests)
        .values({ actorId: c.actor, requestId, draftId: id, revision });
      const [linked] = await sp
        .select()
        .from(policyLinkSets)
        .where(whereSet(c.tenant, id, revision));
      await this.load(sp, row, linked, keys);
      // load는 과거판 무결성만 본다. 초안 상태는 새 연결에서 확인하며 게시 뒤 이력조회를 막지 않는다.
      const states = await sp
        .select({ status: helpdeskVersions.status })
        .from(helpdeskVersions)
        .where(
          and(
            eq(helpdeskVersions.tenantId, c.tenant),
            inArray(
              helpdeskVersions.id,
              documents.map((d) => d.versionId),
            ),
          ),
        );
      if (states.some((v) => v.status !== "draft")) throw conflict();
      return { id, revision, linked: true as const, publishable: false as const, reused: false };
    });
  }

  async readLinkState(tx: Tx, id: string, revision?: number) {
    const c = await scope(tx),
      row = await draft(tx, c.tenant, id),
      number = revision ?? row.revision;
    revisionOf(number);
    if (number < 1 || number > row.revision) throw notFound();
    const [link] = await tx
      .select()
      .from(policyLinkSets)
      .where(whereSet(c.tenant, row.id, number));
    const value = link ? await this.load(tx, row, link, this.keys()) : null;
    await recordAudit(tx, {
      action: "helpdesk.package.links.view",
      targetType: "policy-package",
      targetId: row.id,
      detail: { revision: number },
    });
    return {
      id: row.id,
      revision: number,
      linked: !!link,
      publishable: false as const,
      documents:
        value?.manifest.documents.map((d) => ({
          key: value.bundle.documents[d.index].key,
          documentId: d.documentId,
          versionId: d.versionId,
          kind: d.kind,
          clauses: d.clauses,
        })) ?? [],
    };
  }

  async rotate(tx: Tx, batch = 20) {
    const c = await scope(tx, true),
      keys = this.keys();
    if (!Number.isSafeInteger(batch) || batch < 1 || batch > 20) throw inputError();
    const rows = await tx
      .select()
      .from(policyLinkSets)
      .where(
        and(
          eq(policyLinkSets.tenantId, c.tenant),
          sql`${policyLinkSets.sealed}->>'keyVersion'<>${keys.active}`,
        ),
      )
      .orderBy(asc(policyLinkSets.draftId), asc(policyLinkSets.revision))
      .limit(batch);
    await tx.transaction(async (sp) => {
      for (const link of rows) {
        const row = await draft(sp, c.tenant, link.draftId);
        const { manifest } = await this.load(sp, row, link, keys);
        const sealed = encryptPolicyLinkManifest(
          manifest,
          at(c.tenant, row.id, link.revision),
          keys,
        );
        if (
          JSON.stringify(
            decryptPolicyLinkManifest(sealed, at(c.tenant, row.id, link.revision), keys),
          ) !== JSON.stringify(manifest)
        )
          throw protectedError();
        await recordAudit(sp, {
          action: "helpdesk.package.links.keys.rotate",
          targetType: "policy-package",
          targetId: row.id,
          detail: { revision: link.revision },
        });
        await sp
          .update(policyLinkSets)
          .set({ sealed })
          .where(whereSet(c.tenant, row.id, link.revision));
      }
    });
    return { count: rows.length };
  }
  async verifyKeys(tx: Tx) {
    const c = await scope(tx, true),
      keys = this.keys();
    let cursor: { id: string; revision: number } | null = null,
      count = 0;
    for (;;) {
      const rows: LinkSet[] = await tx
        .select()
        .from(policyLinkSets)
        .where(
          and(
            eq(policyLinkSets.tenantId, c.tenant),
            ...(cursor
              ? [
                  sql`(${policyLinkSets.draftId},${policyLinkSets.revision})>(${cursor.id}::uuid,${cursor.revision}::integer)`,
                ]
              : []),
          ),
        )
        .orderBy(asc(policyLinkSets.draftId), asc(policyLinkSets.revision))
        .limit(20);
      for (const link of rows) {
        await this.load(tx, await draft(tx, c.tenant, link.draftId), link, keys);
        if (link.sealed.keyVersion !== keys.active) throw protectedError();
        count++;
      }
      if (rows.length < 20) break;
      const last = rows[rows.length - 1];
      cursor = { id: last.draftId, revision: last.revision };
    }
    await recordAudit(tx, {
      action: "helpdesk.package.links.keys.verify",
      detail: { count, keyVersion: keys.active },
    });
    return { count };
  }
}
export const policyPackageLinks = new PolicyPackageLinks();
