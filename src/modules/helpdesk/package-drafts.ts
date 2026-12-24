import { createHmac, randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { helpdeskKeys, helpdeskRequestKey, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { currentActor, recordAudit } from "@/modules/auth";
import {
  decryptPolicyBundle,
  decryptPolicyEvaluation,
  encryptPolicyBundle,
  encryptPolicyEvaluation,
} from "./crypto";
import {
  conflict,
  HelpdeskError,
  idOf,
  at as locate,
  notFound,
  plainText,
  revisionOf,
} from "./fields";
import {
  policyBundleVersions,
  policyDraftRequests,
  policyDrafts,
  policyEvaluationVersions,
} from "./package-schema";
import {
  type PolicyPackage,
  parsePolicyPackage,
  planPolicyPackageUpdate,
  policyBundleContentOf,
} from "./policy-package";

type Scope = { tenant: string; actor: string };
type Draft = typeof policyDrafts.$inferSelect;
type BundlePayload = {
  schemaVersion: 1;
  tenantId: string;
  displayName: string;
  bundle: PolicyPackage["bundle"];
};
type PreviewInput = {
  displayName: string;
  packageJson: string;
  draftId: string | null;
  expectedRevision: number;
};
type SaveInput = PreviewInput & { requestId: string };
const inputError = () => new HelpdeskError("INPUT", "규정 묶음 초안 입력을 확인하세요.");
const cryptoError = () => new HelpdeskError("CRYPTO", "규정 묶음 보호 정보를 처리할 수 없습니다.");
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
function targetOf(input: PreviewInput) {
  const id = input.draftId === null ? null : idOf(input.draftId);
  revisionOf(input.expectedRevision);
  if ((id === null) !== (input.expectedRevision === 0)) throw inputError();
  return id;
}
export const summaryOf = (question: string) => {
  const line = question.replace(/\s+/g, " ");
  return Array.from(line).length > 60 ? `${Array.from(line).slice(0, 60).join("")}…` : line;
};
// 안정key로 이전 판과 비교한다. key 자체는 화면에 돌려주지 않는다.
function compare<T, V>(
  before: readonly T[],
  after: readonly T[],
  key: (item: T) => string,
  view: (item: T) => V,
) {
  const old = new Map(before.map((item) => [key(item), JSON.stringify(item)]));
  const kept = new Set(after.map(key));
  return [
    ...after.map((item) => {
      const was = old.get(key(item));
      const change =
        was === undefined
          ? ("added" as const)
          : was === JSON.stringify(item)
            ? ("same" as const)
            : ("changed" as const);
      return { ...view(item), change };
    }),
    ...before
      .filter((item) => !kept.has(key(item)))
      .map((item) => ({ ...view(item), change: "removed" as const })),
  ];
}
async function manager(tx: Tx): Promise<Scope> {
  await lockTimeline(tx);
  const { rows } = await tx.execute(
    sql`select app_tenant_id() as tenant, app_user_id() as actor, app_helpdesk_package_manager() as ok`,
  );
  const c = rows[0] as Scope & { ok: boolean };
  if (!c.ok || !c.actor) throw notFound();
  return c;
}
async function keyScope(tx: Tx) {
  await lockTimeline(tx);
  if ((await currentActor(tx))?.kind !== "system") throw notFound();
  const { rows } = await tx.execute(
    sql`select app_tenant_id() as tenant, app_is_system() and app_actor_ok() as ok`,
  );
  const c = rows[0] as { tenant: string; ok: boolean };
  if (!c.ok || !c.tenant) throw notFound();
  return c.tenant;
}
const address = (tenant: string, id: string, revision: number) => ({
  tenant,
  document: id,
  version: String(revision),
});
const publication = (p: PolicyPackage) => ({
  tenantId: p.tenantId,
  bundleKey: p.bundle.key,
  revision: p.bundle.revision,
  status: "draft" as const,
  stoppedDocumentKeys: [],
});

// 규정 묶음과 정답셋의 불변판 저장소. 연결은 package-links.ts, 게시는 package-publish.ts가 맡는다.
export class PolicyPackageDrafts {
  constructor(
    private readonly keys: () => RecordKeys = helpdeskKeys,
    private readonly requestKey: () => Buffer = helpdeskRequestKey,
  ) {}
  private parse(input: Pick<PreviewInput, "displayName" | "packageJson">, tenant: string) {
    return {
      displayName: locate("묶음 이름", () => plainText(input.displayName, 100)),
      package: parsePolicyPackage(input.packageJson, tenant),
    };
  }
  async preview(tx: Tx, input: PreviewInput) {
    const c = await manager(tx);
    exact(input, ["displayName", "packageJson", "draftId", "expectedRevision"]);
    const id = targetOf(input);
    const next = this.parse(input, c.tenant);
    const { row, previous } = await this.verify(
      tx,
      c,
      next,
      id,
      input.expectedRevision,
      this.keys(),
    );
    // 기존 판과 비교하면 저장된 내용을 읽은 것이므로 열람 감사를 남긴다.
    if (row)
      for (const kind of ["bundle", "evaluation"])
        await recordAudit(tx, {
          action: `helpdesk.package.${kind}.view`,
          targetType: "policy-package",
          targetId: row.id,
          detail: { revision: row.revision },
        });
    const { bundle, evaluation } = next.package;
    return {
      displayName: next.displayName,
      revision: (row?.revision ?? 0) + 1,
      purpose: evaluation.purpose,
      documents: compare(
        previous?.bundle.documents ?? [],
        bundle.documents,
        (d) => d.key,
        (d) => ({ kind: d.kind, title: d.title, clauses: d.clauses.length }),
      ),
      cases: compare(
        previous?.evaluation.cases ?? [],
        evaluation.cases,
        (item) => item.id,
        (item) => ({ question: summaryOf(item.question) }),
      ),
    };
  }
  private async draft(tx: Tx, tenant: string, id: string) {
    const [row] = await tx
      .select()
      .from(policyDrafts)
      .where(and(eq(policyDrafts.tenantId, tenant), eq(policyDrafts.id, idOf(id))));
    if (!row) throw notFound();
    return row;
  }
  private async loadBundle(tx: Tx, row: Draft, revision: number, keys = this.keys()) {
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
      const payload = decryptPolicyBundle(
        b.sealed,
        address(row.tenantId, row.id, revision),
        keys,
      ) as BundlePayload;
      exact(payload, ["schemaVersion", "tenantId", "displayName", "bundle"]);
      if (payload.schemaVersion !== 1 || payload.tenantId !== row.tenantId) throw cryptoError();
      return {
        displayName: plainText(payload.displayName, 100),
        bundle: policyBundleContentOf(payload.bundle),
        bundleRow: b,
      };
    } catch {
      throw cryptoError();
    }
  }

  // 평가 조회는 기대조항 참조검증을 위해 규정 부분도 필요하다. 규정 단독조회는 이 함수를 쓰지 않는다.
  private async load(tx: Tx, row: Draft, revision: number, keys = this.keys()) {
    const conditions = (table: typeof policyBundleVersions | typeof policyEvaluationVersions) =>
      and(
        eq(table.tenantId, row.tenantId),
        eq(table.draftId, row.id),
        eq(table.revision, revision),
      );
    const [b] = await tx
      .select()
      .from(policyBundleVersions)
      .where(conditions(policyBundleVersions));
    const [e] = await tx
      .select()
      .from(policyEvaluationVersions)
      .where(conditions(policyEvaluationVersions));
    if (!b || !e) throw notFound();
    try {
      const at = address(row.tenantId, row.id, revision);
      const bundle = decryptPolicyBundle(b.sealed, at, keys) as BundlePayload;
      exact(bundle, ["schemaVersion", "tenantId", "displayName", "bundle"]);
      const evaluation = decryptPolicyEvaluation(e.sealed, at, keys) as {
        evaluation: PolicyPackage["evaluation"];
      };
      exact(evaluation, ["evaluation"]);
      if (bundle.schemaVersion !== 1 || bundle.tenantId !== row.tenantId) throw cryptoError();
      const p = parsePolicyPackage(
        JSON.stringify({
          schemaVersion: 1,
          tenantId: row.tenantId,
          bundle: bundle.bundle,
          evaluation: evaluation.evaluation,
        }),
        row.tenantId,
      );
      if (p.evaluation.purpose !== row.purpose) throw cryptoError();
      return {
        displayName: plainText(bundle.displayName, 100),
        package: p,
        bundleRow: b,
        evaluationRow: e,
      };
    } catch {
      throw cryptoError();
    }
  }
  // 미리보기와 저장이 같은 규칙으로 판정한다. 여기서는 아무것도 쓰지 않는다.
  private async verify(
    tx: Tx,
    c: Scope,
    next: { displayName: string; package: PolicyPackage },
    requestedId: string | null,
    expectedRevision: number,
    keys: RecordKeys,
  ) {
    const row = requestedId ? await this.draft(tx, c.tenant, requestedId) : null;
    let previous: PolicyPackage | null = null;
    if (row) {
      if (row.revision !== expectedRevision || row.revision >= 1_999_999_999) throw conflict();
      previous = (await this.load(tx, row, row.revision, keys)).package;
      planPolicyPackageUpdate(
        previous,
        next.package,
        publication(previous),
        publication(next.package),
      );
    } else if (next.package.bundle.revision !== 1 || next.package.evaluation.revision !== 1)
      throw new HelpdeskError("INPUT", "새 묶음은 규정과 정답셋을 모두 1판으로 시작하세요.");
    // 안정key는 암호문에만 둔다. 회사 범위의 현재판만 제한해 중복을 확인한다.
    const candidates = await tx
      .select({
        id: policyDrafts.id,
        revision: policyDrafts.revision,
        sealed: policyBundleVersions.sealed,
      })
      .from(policyDrafts)
      .innerJoin(
        policyBundleVersions,
        and(
          eq(policyBundleVersions.tenantId, policyDrafts.tenantId),
          eq(policyBundleVersions.draftId, policyDrafts.id),
          eq(policyBundleVersions.revision, policyDrafts.revision),
        ),
      )
      .where(eq(policyDrafts.tenantId, c.tenant))
      .orderBy(asc(policyDrafts.id))
      .limit(51);
    if (candidates.length > 50 || (!row && candidates.length >= 50))
      throw new HelpdeskError("LIMIT", "회사별 규정 묶음 한도에 도달했습니다.");
    const bundlePayload = {
      schemaVersion: 1,
      tenantId: c.tenant,
      displayName: next.displayName,
      bundle: next.package.bundle,
    };
    let projectedBytes = Buffer.byteLength(JSON.stringify(bundlePayload), "utf8");
    let bytes = 0;
    for (const candidate of candidates) {
      let content: BundlePayload;
      try {
        content = decryptPolicyBundle(
          candidate.sealed,
          address(c.tenant, candidate.id, candidate.revision),
          keys,
        ) as BundlePayload;
        exact(content, ["schemaVersion", "tenantId", "displayName", "bundle"]);
        if (
          content.tenantId !== c.tenant ||
          content.schemaVersion !== 1 ||
          typeof content.bundle?.key !== "string"
        )
          throw cryptoError();
        policyBundleContentOf(content.bundle);
        plainText(content.displayName, 100);
        const size = Buffer.byteLength(JSON.stringify(content), "utf8");
        bytes += size;
        if (candidate.id !== requestedId) projectedBytes += size;
      } catch {
        throw cryptoError();
      }
      if (bytes > 4 * 1024 * 1024 || projectedBytes > 4 * 1024 * 1024)
        throw new HelpdeskError("LIMIT", "규정 묶음 검증 용량을 넘었습니다.");
      if (candidate.id !== requestedId && content.bundle.key === next.package.bundle.key)
        throw conflict();
    }
    return { row, previous, bundlePayload };
  }
  async saveDraft(tx: Tx, input: SaveInput) {
    const c = await manager(tx);
    exact(input, ["displayName", "packageJson", "requestId", "draftId", "expectedRevision"]);
    const requestId = idOf(input.requestId),
      requestedId = targetOf(input);
    const next = this.parse(input, c.tenant);
    const fingerprint = createHmac("sha256", this.requestKey())
      .update(
        JSON.stringify([
          "helpdesk-policy-draft-save-v1",
          c.tenant,
          c.actor,
          requestId,
          requestedId,
          input.expectedRevision,
          next.displayName,
          next.package,
        ]),
      )
      .digest("hex");
    const [existing] = await tx
      .select()
      .from(policyDraftRequests)
      .where(
        and(
          eq(policyDraftRequests.tenantId, c.tenant),
          eq(policyDraftRequests.actorId, c.actor),
          eq(policyDraftRequests.requestId, requestId),
        ),
      );
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw conflict();
      return {
        id: existing.draftId,
        revision: existing.revision,
        stage: "unlinked" as const,
        publishable: false as const,
        reused: true,
      };
    }
    const keys = this.keys(),
      { row, bundlePayload } = await this.verify(
        tx,
        c,
        next,
        requestedId,
        input.expectedRevision,
        keys,
      );
    const id = requestedId ?? randomUUID(),
      revision = (row?.revision ?? 0) + 1,
      at = address(c.tenant, id, revision);
    const bundle = encryptPolicyBundle(bundlePayload, at, keys);
    const evaluation = encryptPolicyEvaluation({ evaluation: next.package.evaluation }, at, keys);
    await tx.transaction(async (sp) => {
      if (!row)
        await sp
          .insert(policyDrafts)
          .values({ id, revision, purpose: next.package.evaluation.purpose, createdBy: c.actor });
      await sp
        .insert(policyBundleVersions)
        .values({ draftId: id, revision, createdBy: c.actor, sealed: bundle });
      await sp
        .insert(policyEvaluationVersions)
        .values({ draftId: id, revision, createdBy: c.actor, sealed: evaluation });
      await recordAudit(sp, {
        action: "helpdesk.package.snapshot.save",
        targetType: "policy-package",
        targetId: id,
        detail: { revision },
      });
      await sp
        .insert(policyDraftRequests)
        .values({ actorId: c.actor, requestId, draftId: id, revision, fingerprint });
      if (row)
        await sp
          .update(policyDrafts)
          .set({ revision })
          .where(and(eq(policyDrafts.tenantId, c.tenant), eq(policyDrafts.id, id)));
    });
    return { id, revision, stage: "unlinked" as const, publishable: false as const, reused: false };
  }
  private async readTarget(tx: Tx, id: string, revision: number | undefined) {
    const c = await manager(tx),
      row = await this.draft(tx, c.tenant, id),
      number = revision ?? row.revision;
    revisionOf(number);
    if (number < 1 || number > row.revision) throw notFound();
    return { row, number };
  }
  async readBundle(tx: Tx, id: string, revision?: number) {
    const { row, number } = await this.readTarget(tx, id, revision);
    const value = await this.loadBundle(tx, row, number);
    await recordAudit(tx, {
      action: "helpdesk.package.bundle.view",
      targetType: "policy-package",
      targetId: row.id,
      detail: { revision: number },
    });
    return {
      id: row.id,
      revision: number,
      currentRevision: row.revision,
      stage: row.stage,
      publishable: false as const,
      displayName: value.displayName,
      bundle: value.bundle,
    };
  }
  async readEvaluation(tx: Tx, id: string, revision?: number) {
    const { row, number } = await this.readTarget(tx, id, revision);
    const value = await this.load(tx, row, number);
    await recordAudit(tx, {
      action: "helpdesk.package.evaluation.view",
      targetType: "policy-package",
      targetId: row.id,
      detail: { revision: number },
    });
    return {
      id: row.id,
      revision: number,
      currentRevision: row.revision,
      stage: row.stage,
      evaluation: value.package.evaluation,
    };
  }
  async rotate(tx: Tx, batch = 20) {
    const tenant = await keyScope(tx);
    if (!Number.isSafeInteger(batch) || batch < 1 || batch > 20) throw inputError();
    const keys = this.keys();
    const rows = await tx
      .select({ draft: policyDrafts, revision: policyBundleVersions.revision })
      .from(policyBundleVersions)
      .innerJoin(
        policyDrafts,
        and(
          eq(policyDrafts.tenantId, policyBundleVersions.tenantId),
          eq(policyDrafts.id, policyBundleVersions.draftId),
        ),
      )
      .innerJoin(
        policyEvaluationVersions,
        and(
          eq(policyEvaluationVersions.tenantId, policyBundleVersions.tenantId),
          eq(policyEvaluationVersions.draftId, policyBundleVersions.draftId),
          eq(policyEvaluationVersions.revision, policyBundleVersions.revision),
        ),
      )
      .where(
        and(
          eq(policyDrafts.tenantId, tenant),
          sql`(${policyBundleVersions.sealed}->>'keyVersion'<>${keys.active} or ${policyEvaluationVersions.sealed}->>'keyVersion'<>${keys.active})`,
        ),
      )
      .orderBy(asc(policyBundleVersions.draftId), asc(policyBundleVersions.revision))
      .limit(batch);
    await tx.transaction(async (sp) => {
      for (const row of rows) {
        const v = await this.load(sp, row.draft, row.revision, keys),
          at = address(tenant, row.draft.id, row.revision);
        const beforeBundle = decryptPolicyBundle(v.bundleRow.sealed, at, keys),
          beforeEvaluation = decryptPolicyEvaluation(v.evaluationRow.sealed, at, keys);
        const bundle = encryptPolicyBundle(beforeBundle, at, keys),
          evaluation = encryptPolicyEvaluation(beforeEvaluation, at, keys);
        if (
          JSON.stringify(decryptPolicyBundle(bundle, at, keys)) !== JSON.stringify(beforeBundle) ||
          JSON.stringify(decryptPolicyEvaluation(evaluation, at, keys)) !==
            JSON.stringify(beforeEvaluation)
        )
          throw cryptoError();
        await recordAudit(sp, {
          action: "helpdesk.package.keys.rotate",
          targetType: "policy-package",
          targetId: row.draft.id,
          detail: { revision: row.revision },
        });
        const where = (table: typeof policyBundleVersions | typeof policyEvaluationVersions) =>
          and(
            eq(table.tenantId, tenant),
            eq(table.draftId, row.draft.id),
            eq(table.revision, row.revision),
          );
        await sp
          .update(policyBundleVersions)
          .set({ sealed: bundle })
          .where(where(policyBundleVersions));
        await sp
          .update(policyEvaluationVersions)
          .set({ sealed: evaluation })
          .where(where(policyEvaluationVersions));
      }
    });
    return { count: rows.length };
  }
  async verifyKeys(tx: Tx) {
    const tenant = await keyScope(tx),
      keys = this.keys();
    let cursor: { draftId: string; revision: number } | null = null,
      count = 0;
    for (;;) {
      const rows: { draft: Draft; revision: number }[] = await tx
        .select({ draft: policyDrafts, revision: policyBundleVersions.revision })
        .from(policyBundleVersions)
        .innerJoin(
          policyDrafts,
          and(
            eq(policyDrafts.tenantId, policyBundleVersions.tenantId),
            eq(policyDrafts.id, policyBundleVersions.draftId),
          ),
        )
        .where(
          and(
            eq(policyDrafts.tenantId, tenant),
            ...(cursor
              ? [
                  sql`(${policyBundleVersions.draftId},${policyBundleVersions.revision})>(${cursor.draftId}::uuid,${cursor.revision}::integer)`,
                ]
              : []),
          ),
        )
        .orderBy(asc(policyBundleVersions.draftId), asc(policyBundleVersions.revision))
        .limit(20);
      for (const row of rows) {
        const value = await this.load(tx, row.draft, row.revision, keys);
        if (
          value.bundleRow.sealed.keyVersion !== keys.active ||
          value.evaluationRow.sealed.keyVersion !== keys.active
        )
          throw cryptoError();
        count++;
      }
      if (rows.length < 20) break;
      const last = rows[rows.length - 1];
      cursor = { draftId: last.draft.id, revision: last.revision };
    }
    await recordAudit(tx, {
      action: "helpdesk.package.keys.verify",
      detail: { count, keyVersion: keys.active },
    });
    return { count };
  }
}
export const policyPackageDrafts = new PolicyPackageDrafts();
