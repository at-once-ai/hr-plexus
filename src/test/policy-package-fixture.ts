import type { Tx } from "@/db/client";
import { policyBundleVersions } from "@/modules/helpdesk/package-schema";

// A2a 저장소 시험 전용 합성자료. 실제 회사 규정/개인정보/교육용 holdout을 쓰지 않는다.
export function syntheticPolicyPackage(tenantId: string, key = "synthetic-benefits") {
  return {
    schemaVersion: 1,
    tenantId,
    bundle: {
      key,
      revision: 1,
      documents: [
        {
          key: "education",
          title: "합성 전용 교육지원",
          kind: "company",
          source: "합성 출처",
          reviewedOn: null,
          applicability: "시험 전용",
          effectiveFrom: "2026-01-01",
          effectiveTo: null,
          clauses: [
            {
              key: "limit",
              name: "지원 한도",
              body: "합성 교육비는 연 100만원, 사전 승인이 필요합니다.",
            },
          ],
        },
      ],
    },
    evaluation: {
      key: "synthetic-evaluation",
      revision: 1,
      bundleKey: key,
      bundleRevision: 1,
      purpose: "holdout",
      cases: [
        {
          id: "education-case",
          asOf: "2026-10-30",
          question: "합성 교육비 한도는요?",
          history: [],
          expected: {
            route: "answer",
            mustInclude: ["100만원", "사전 승인"],
            mustNotInclude: ["승인 불필요"],
            citations: [{ documentKey: "education", clauseKey: "limit" }],
          },
        },
      ],
    },
  };
}
export function nextSyntheticPolicyPackage(tenantId: string, key = "synthetic-benefits") {
  const p = syntheticPolicyPackage(tenantId, key);
  p.bundle.revision = 2;
  p.evaluation.revision = 2;
  p.evaluation.bundleRevision = 2;
  p.bundle.documents[0].clauses[0].body = "합성 교육비는 연 120만원, 사전 승인이 필요합니다.";
  p.evaluation.cases[0].expected.mustInclude = ["120만원", "사전 승인"];
  return p;
}

// 첫 규정봉투 UPDATE 직후 실패를 주입한다. 제품에는 실패 훅을 추가하지 않는다.
export function afterPolicyBundleUpdate(tx: Tx, interleave: () => Promise<unknown>): Tx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "transaction")
        return (fn: Parameters<Tx["transaction"]>[0]) =>
          target.transaction((sp) => fn(afterPolicyBundleUpdate(sp, interleave)));
      if (property === "update")
        return (table: Parameters<Tx["update"]>[0]) => {
          if (table !== policyBundleVersions) return target.update(table);
          const builder = target.update(policyBundleVersions);
          return {
            set: (data: Parameters<typeof builder.set>[0]) => {
              const update = builder.set(data);
              return {
                where: async (condition: Parameters<typeof update.where>[0]) => {
                  const result = await update.where(condition);
                  await interleave();
                  return result;
                },
              };
            },
          };
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
