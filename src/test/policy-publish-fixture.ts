import { randomUUID } from "node:crypto";
import type { RecordKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { PolicyPackageDrafts } from "@/modules/helpdesk/package-drafts";
import { PolicyPackageLinks } from "@/modules/helpdesk/package-links";
import { PolicyPackagePublisher } from "@/modules/helpdesk/package-publish";
import { setupAuthCompany } from "./auth-fixture";
import { syntheticPolicyPackage } from "./policy-package-fixture";
import { subscribeForTest } from "./subscription-fixture";

// 미채택 서식 1개, 회사 규정 1개, 법령 참고 1개와 문항 2개로 된 합성 묶음이다.
export function publishablePackage(tenantId: string, revision = 1) {
  const p = syntheticPolicyPackage(tenantId);
  const [company] = p.bundle.documents;
  company.clauses[0].body = `합성 교육비는 연 ${revision}00만원, 사전 승인이 필요합니다.`;
  const template = structuredClone(company);
  Object.assign(template, { key: "unadopted", kind: "template", title: "미채택 합성 서식" });
  const law = structuredClone(company);
  Object.assign(law, {
    key: "law",
    kind: "law_reference",
    title: "합성 휴게 참고",
    source: "합성 법령 출처",
    reviewedOn: "2026-10-01",
    applicability: "시험 조건에서만 참고",
  });
  law.clauses[0].name = "휴게";
  law.clauses[0].body = "합성 휴게시간은 근로시간 도중에 제공합니다.";
  p.bundle.documents = [template, company, law];
  const second = structuredClone(p.evaluation.cases[0]);
  second.id = "break-case";
  second.question = "합성 휴게시간은요?";
  second.expected.mustInclude = ["근로시간 도중"];
  second.expected.citations = [{ documentKey: "law", clauseKey: "limit" }];
  p.evaluation.cases.push(second);
  p.bundle.revision = revision;
  p.evaluation.revision = revision;
  p.evaluation.bundleRevision = revision;
  return p;
}
export type PublishablePackage = ReturnType<typeof publishablePackage>;

export async function setupPolicyCompany(db: Db, keys: () => RecordKeys, requestKey: () => Buffer) {
  const c = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["hr_ops"]);
  const drafts = new PolicyPackageDrafts(keys, requestKey),
    links = new PolicyPackageLinks(keys),
    publisher = new PolicyPackagePublisher(keys);
  const hr = <T>(fn: (tx: Tx) => Promise<T>) => c.as("hrAll", fn);
  let id: string | null = null;
  let revision = 0;
  const draftId = () => {
    if (!id) throw new Error("먼저 초안을 저장하세요.");
    return id;
  };
  const save = async (p: PublishablePackage = publishablePackage(c.tenantId, revision + 1)) => {
    const saved = await hr((tx) =>
      drafts.saveDraft(tx, {
        displayName: "합성 게시 묶음",
        packageJson: JSON.stringify(p),
        requestId: randomUUID(),
        draftId: id,
        expectedRevision: revision,
      }),
    );
    id = saved.id;
    revision = saved.revision;
  };
  const link = () =>
    hr((tx) =>
      links.linkDraft(tx, {
        draftId: draftId(),
        expectedRevision: revision,
        requestId: randomUUID(),
      }),
    );
  const state = () => hr((tx) => publisher.readState(tx, draftId()));
  // 화면이 방금 읽은 판과 순번을 그대로 돌려보내는 요청을 흉내 낸다.
  const target = async () => ({
    draftId: draftId(),
    expectedRevision: revision,
    expectedSeq: (await state()).seq,
  });
  const check = async () => {
    const t = await target();
    return hr((tx) => publisher.check(tx, t));
  };
  const confirm = async (...caseIds: string[]) => {
    const t = await target();
    for (const caseId of caseIds) await hr((tx) => publisher.confirmCase(tx, { ...t, caseId }));
  };
  const publish = async () => {
    const input = { ...(await target()), requestId: randomUUID() };
    return { input, result: await hr((tx) => publisher.publish(tx, input)) };
  };
  const ready = async (p?: PublishablePackage) => {
    await save(p);
    await link();
    await check();
    await confirm("education-case", "break-case");
  };
  const documentId = async (key: string) => {
    const linked = await hr((tx) => links.readLinkState(tx, draftId()));
    const found = linked.documents.find((d) => d.key === key);
    if (!found) throw new Error("연결된 문서가 없습니다.");
    return found.documentId;
  };
  const stop = async (key: string | null) => {
    const input = {
      draftId: draftId(),
      documentId: key ? await documentId(key) : null,
      expectedSeq: (await state()).seq,
      requestId: randomUUID(),
    };
    return { input, result: await hr((tx) => publisher.stop(tx, input)) };
  };
  return {
    ...c,
    hr,
    drafts,
    links,
    publisher,
    draftId,
    save,
    link,
    state,
    target,
    check,
    confirm,
    publish,
    ready,
    documentId,
    stop,
  };
}
