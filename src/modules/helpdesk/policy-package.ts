import { isCalendarDate } from "@/lib/input";
import { parseStrictJson } from "@/lib/strict-json";
import { datesOf, HELP_DESK_LIMITS, HelpdeskError, plainText, UUID } from "./fields";

// A1 전용 메모리 형식. 인증/DB/실제 검색/모델 호출 경로에는 아직 연결하지 않는다.
export const POLICY_PACKAGE_LIMITS = {
  bytes: 1024 * 1024,
  documents: 10,
  cases: 100,
  citations: 5,
  criteria: 20,
  history: 4,
} as const;

type Clause = { key: string; name: string; body: string };
type Document = {
  key: string;
  title: string;
  kind: "company" | "template" | "law_reference";
  source: string;
  reviewedOn: string | null;
  applicability: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  clauses: Clause[];
};
type Citation = { documentKey: string; clauseKey: string };
type EvaluationCase = {
  id: string;
  asOf: string;
  question: string;
  history: { role: "user" | "assistant"; content: string }[];
  expected: {
    route: "answer" | "clarify" | "handoff";
    mustInclude: string[];
    mustNotInclude: string[];
    citations: Citation[];
  };
};
type PackageData = {
  schemaVersion: 1;
  tenantId: string;
  bundle: { key: string; revision: number; documents: Document[] };
  evaluation: {
    key: string;
    revision: number;
    bundleKey: string;
    bundleRevision: number;
    purpose: "adjustment" | "holdout";
    cases: EvaluationCase[];
  };
};
type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
export type PolicyPackage = DeepReadonly<PackageData>;
export type PackagePublication = {
  tenantId: string;
  bundleKey: string;
  revision: number;
  status: "draft" | "published" | "stopped";
  stoppedDocumentKeys: readonly string[];
};

const validated = new WeakSet<object>();
const invalid = () => new HelpdeskError("INPUT", "규정 묶음의 형식·참조·버전을 확인하세요.");
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key)))
    throw invalid();
  return value as Record<string, unknown>;
}
function list(value: unknown, max: number, min = 0): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw invalid();
  return value;
}
function key(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_-]{0,49}$/.test(value)) throw invalid();
  return value;
}
function tenant(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw invalid();
  return value.toLowerCase();
}
function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) >= 2_000_000_000)
    throw invalid();
  return value as number;
}
function date(value: unknown): string {
  if (!isCalendarDate(value)) throw invalid();
  return value;
}
function option<T extends string>(value: unknown, options: readonly T[]): T {
  if (!options.includes(value as T)) throw invalid();
  return value as T;
}
function distinct<T>(values: T[], identity: (item: T) => string): T[] {
  if (new Set(values.map(identity)).size !== values.length) throw invalid();
  return values;
}
function freeze<T>(value: T): DeepReadonly<T> {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}
function assertValidated(value: PolicyPackage) {
  if (!value || !validated.has(value)) throw invalid();
}
function criteria(value: unknown): string[] {
  return distinct(
    list(value, POLICY_PACKAGE_LIMITS.criteria).map((v) =>
      plainText(v, HELP_DESK_LIMITS.body, true),
    ),
    (v) => v,
  );
}
function document(value: unknown): Document {
  const d = object(value, [
    "key",
    "title",
    "kind",
    "source",
    "reviewedOn",
    "applicability",
    "effectiveFrom",
    "effectiveTo",
    "clauses",
  ]);
  const kind = option(d.kind, ["company", "template", "law_reference"] as const);
  const source = d.source === "" ? "" : plainText(d.source, 1000);
  const applicability = d.applicability === "" ? "" : plainText(d.applicability, 2000, true);
  const reviewedOn = d.reviewedOn === null ? null : date(d.reviewedOn);
  if (kind === "law_reference" && (!source || !applicability || !reviewedOn)) throw invalid();
  return {
    key: key(d.key),
    title: plainText(d.title, HELP_DESK_LIMITS.name),
    kind,
    source,
    reviewedOn,
    applicability,
    ...datesOf(d.effectiveFrom, d.effectiveTo),
    clauses: distinct(
      list(d.clauses, HELP_DESK_LIMITS.clauses, 1).map((raw) => {
        const c = object(raw, ["key", "name", "body"]);
        return {
          key: key(c.key),
          name: plainText(c.name, HELP_DESK_LIMITS.name),
          body: plainText(c.body, HELP_DESK_LIMITS.body, true),
        };
      }),
      (c) => c.key,
    ),
  };
}
function evaluationCase(value: unknown, documents: Document[]): EvaluationCase {
  const c = object(value, ["id", "asOf", "question", "history", "expected"]);
  const e = object(c.expected, ["route", "mustInclude", "mustNotInclude", "citations"]);
  const asOf = date(c.asOf);
  const route = option(e.route, ["answer", "clarify", "handoff"] as const);
  const mustInclude = criteria(e.mustInclude);
  const mustNotInclude = criteria(e.mustNotInclude);
  if (mustInclude.some((item) => mustNotInclude.includes(item))) throw invalid();
  const citations = distinct(
    list(e.citations, POLICY_PACKAGE_LIMITS.citations).map((raw) => {
      const r = object(raw, ["documentKey", "clauseKey"]);
      const ref = { documentKey: key(r.documentKey), clauseKey: key(r.clauseKey) };
      const d = documents.find((doc) => doc.key === ref.documentKey);
      if (
        !d ||
        d.kind === "template" ||
        !d.clauses.some((clause) => clause.key === ref.clauseKey) ||
        d.effectiveFrom > asOf ||
        (d.effectiveTo !== null && d.effectiveTo < asOf)
      )
        throw invalid();
      return ref;
    }),
    (r) => `${r.documentKey}/${r.clauseKey}`,
  );
  if (route === "answer" && (!citations.length || !mustInclude.length)) throw invalid();
  return {
    id: key(c.id),
    asOf,
    question: plainText(c.question, HELP_DESK_LIMITS.body, true),
    history: list(c.history, POLICY_PACKAGE_LIMITS.history).map((raw) => {
      const m = object(raw, ["role", "content"]);
      return {
        role: option(m.role, ["user", "assistant"] as const),
        content: plainText(m.content, HELP_DESK_LIMITS.body, true),
      };
    }),
    expected: { route, mustInclude, mustNotInclude, citations },
  };
}

// 보호된 규정 부분의 재검증에도 사용한다. 평가 원문을 함께 복호화할 필요가 없다.
export function policyBundleContentOf(value: unknown): PackageData["bundle"] {
  const b = object(value, ["key", "revision", "documents"]);
  return {
    key: key(b.key),
    revision: revision(b.revision),
    documents: distinct(
      list(b.documents, POLICY_PACKAGE_LIMITS.documents).map(document),
      (d) => d.key,
    ),
  };
}

// 이미 메모리에 있는 문자열만 받는다. 실제 파일/HTTP 읽기 전 상한은 A2에서 별도로 검사한다.
export function parsePolicyPackage(text: string, contextTenantId: string): PolicyPackage {
  if (
    typeof text !== "string" ||
    text.length > POLICY_PACKAGE_LIMITS.bytes ||
    Buffer.byteLength(text, "utf8") > POLICY_PACKAGE_LIMITS.bytes
  )
    throw new HelpdeskError("INPUT", "규정 묶음은 1MiB 이내의 JSON으로 전달하세요.");
  let raw: unknown;
  try {
    raw = parseStrictJson(text);
  } catch {
    throw invalid();
  }
  const p = object(raw, ["schemaVersion", "tenantId", "bundle", "evaluation"]);
  if (p.schemaVersion !== 1 || tenant(p.tenantId) !== tenant(contextTenantId)) throw invalid();
  const bundle = policyBundleContentOf(p.bundle);
  const e = object(p.evaluation, [
    "key",
    "revision",
    "bundleKey",
    "bundleRevision",
    "purpose",
    "cases",
  ]);
  if (key(e.bundleKey) !== bundle.key || revision(e.bundleRevision) !== bundle.revision)
    throw invalid();
  const result = freeze({
    schemaVersion: 1 as const,
    tenantId: tenant(p.tenantId),
    bundle,
    evaluation: {
      key: key(e.key),
      revision: revision(e.revision),
      bundleKey: bundle.key,
      bundleRevision: bundle.revision,
      purpose: option(e.purpose, ["adjustment", "holdout"] as const),
      cases: distinct(
        list(e.cases, POLICY_PACKAGE_LIMITS.cases, 1).map((c) =>
          evaluationCase(c, bundle.documents),
        ),
        (c) => c.id,
      ),
    },
  });
  validated.add(result);
  return result;
}

function publicationOf(p: PolicyPackage, value: PackagePublication): PackagePublication {
  const v = object(value, ["tenantId", "bundleKey", "revision", "status", "stoppedDocumentKeys"]);
  if (tenant(v.tenantId) !== p.tenantId || key(v.bundleKey) !== p.bundle.key) throw invalid();
  const stoppedDocumentKeys = distinct(
    list(v.stoppedDocumentKeys, POLICY_PACKAGE_LIMITS.documents).map(key),
    (v) => v,
  ).sort();
  if (stoppedDocumentKeys.some((k) => !p.bundle.documents.some((d) => d.key === k)))
    throw invalid();
  return {
    tenantId: p.tenantId,
    bundleKey: p.bundle.key,
    revision: revision(v.revision),
    status: option(v.status, ["draft", "published", "stopped"] as const),
    stoppedDocumentKeys,
  };
}

// 호출자가 제공하는 합성 게시 스냅샷으로만 선택한다. 실제 권한/RLS·검색 정확도 검증이 아니다.
export function selectPublishedPackageClauses(
  p: PolicyPackage,
  publication: PackagePublication,
  asOf: string,
) {
  assertValidated(p);
  const v = publicationOf(p, publication);
  const at = date(asOf);
  if (v.status !== "published" || v.revision !== p.bundle.revision) return freeze([]);
  return freeze(
    p.bundle.documents.flatMap((d) =>
      d.kind === "template" ||
      v.stoppedDocumentKeys.includes(d.key) ||
      d.effectiveFrom > at ||
      (d.effectiveTo !== null && d.effectiveTo < at)
        ? []
        : d.clauses.map((c) => ({
            tenantId: p.tenantId,
            bundleKey: p.bundle.key,
            bundleRevision: p.bundle.revision,
            documentKey: d.key,
            clauseKey: c.key,
            title: d.title,
            name: c.name,
            body: c.body,
            kind: d.kind,
            source: d.source,
            reviewedOn: d.reviewedOn,
            applicability: d.applicability,
            effectiveFrom: d.effectiveFrom,
            effectiveTo: d.effectiveTo,
          })),
    ),
  );
}

export function planPolicyPackageUpdate(
  previous: PolicyPackage,
  next: PolicyPackage,
  previousPublication: PackagePublication,
  nextPublication: PackagePublication,
) {
  assertValidated(previous);
  assertValidated(next);
  const before = publicationOf(previous, previousPublication);
  const after = publicationOf(next, nextPublication);
  if (
    previous.tenantId !== next.tenantId ||
    previous.bundle.key !== next.bundle.key ||
    previous.evaluation.key !== next.evaluation.key ||
    previous.evaluation.purpose !== next.evaluation.purpose ||
    next.bundle.revision < previous.bundle.revision ||
    next.evaluation.revision < previous.evaluation.revision ||
    (next.bundle.revision === previous.bundle.revision &&
      JSON.stringify(previous.bundle) !== JSON.stringify(next.bundle)) ||
    (next.evaluation.revision === previous.evaluation.revision &&
      JSON.stringify(previous.evaluation) !== JSON.stringify(next.evaluation))
  )
    throw new HelpdeskError(
      "CONFLICT",
      "같은 버전을 덮어쓰거나 다른 회사의 자료로 바꿀 수 없습니다.",
    );
  const reasons: string[] = [];
  if (next.bundle.revision !== previous.bundle.revision) reasons.push("bundle_changed");
  if (next.evaluation.revision !== previous.evaluation.revision) reasons.push("evaluation_changed");
  if (JSON.stringify(before) !== JSON.stringify(after)) reasons.push("publication_changed");
  if (after.status !== "published" || after.revision !== next.bundle.revision)
    reasons.push("publication_unavailable");
  if (
    next.evaluation.cases.some((c) =>
      c.expected.citations.some((r) => after.stoppedDocumentKeys.includes(r.documentKey)),
    )
  )
    reasons.push("evidence_unavailable");
  return freeze({
    requiresReview: reasons.length > 0,
    reasons,
    caseIds: reasons.length ? next.evaluation.cases.map((c) => c.id) : [],
  });
}
