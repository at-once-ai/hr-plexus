import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { econtractKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudit, recordView, todayOf } from "@/modules/auth";
import { employeeAsOf, getTenant } from "@/modules/core-hr";
import { requireSubscribed } from "@/modules/subscription";
import { type Original, packBase, unpackBase } from "./body";
import { isEditable } from "./client";
import {
  allowsExternal,
  isExternalKind,
  isSoloKind,
  type Kind,
  parseContent,
  parseFilled,
  SIGNER_TITLE,
  UPLOAD_KIND,
} from "./content";
import { seal, unseal } from "./crypto";
import { parseExpiryNote } from "./expiry";
import { type External, externalListName, externalSystem, parseExternal } from "./external-party";
import { requirePrintable } from "./pdf";
import { contractDrafts, contractRequests, contractRevisions } from "./schema";
import {
  contractEndDate,
  missingOf,
  periodFieldNames,
  readSnapshot,
  type Snapshot,
} from "./snapshot";
import { ContractTemplates } from "./templates";
import { ContractError, expectedRevision, NOTICE, nextRevision, REQUEST_DAYS, UUID } from "./terms";
import { parseMarks, parseOptionalDate, parseTitle } from "./upload";
import { type Converted, loadPage, storePages } from "./upload-pages";
import { contractViews } from "./views";

const unavailable = () =>
  new ContractError("NOT_FOUND", "계약을 찾을 수 없거나 사용할 권한이 없습니다.");
const conflict = () =>
  new ContractError(
    "CONFLICT",
    "계약이 그사이 바뀌었거나 이미 처리됐습니다. 화면을 새로고침해 확인하세요.",
  );

export async function contractActor(tx: Tx) {
  await requireSubscribed(tx, "econtract");
  const result = await tx.execute(
    sql`select app_tenant_id() as tenant, app_user_id() as actor, app_econtract_actor() as ok`,
  );
  const row = result.rows[0] as { tenant: string; actor: string; ok: boolean };
  if (!row.ok) throw unavailable();
  return row;
}
async function parties(
  tx: Tx,
  employee: string | null,
  employeeUser: string | null,
  companySigner: string | null,
) {
  // 외부인과의 계약은 직원 둘이 모두 비어 있고, 직원 단독 서명 문서는 회사 서명자가 비어 있다(C2).
  const ids = [
    ...(employee === null && employeeUser === null ? [] : [employee, employeeUser]),
    ...(companySigner === null ? [] : [companySigner]),
  ];
  if (!ids.length || !ids.every((id) => typeof id === "string" && UUID.test(id)))
    throw unavailable();
  const result = await tx.execute(
    sql`select app_econtract_parties(${employee}::uuid, ${employeeUser}::uuid, ${companySigner}::uuid) as ok`,
  );
  if (!(result.rows[0] as { ok: boolean }).ok) throw unavailable();
}
// 사원이면 등록된 이름을 쓰고, 사원과 연결되지 않은 계정만 입력한 이름을 받는다.
export async function companySigner(tx: Tx, id: string, input: unknown) {
  const result = await tx.execute(sql`select name from app_econtract_signer(${id}::uuid)`);
  const found = result.rows[0] as { name: string | null } | undefined;
  if (!found) throw unavailable();
  const linked = found.name;
  if (linked) return { name: linked, typed: null };
  const typed = typeof input === "string" ? input.trim() : "";
  if (!typed || typed.length > 80 || /\p{Cc}/u.test(typed))
    throw new ContractError("INPUT", "회사 서명자의 이름을 80자 이내로 입력하세요.");
  return { name: typed, typed };
}
export const pageView = (id: string, revision: number, page: number) => ({
  action: "econtract.page.view",
  targetType: "econtract",
  targetId: id,
  detail: { revision, page },
});
const uploadOf = (file: Converted, expiresOn?: string) => ({
  id: randomUUID(),
  fileHash: file.fileHash,
  pages: file.pages.map(({ width, height, hash }) => ({ width, height, hash })),
  marks: [],
  omitted: file.omitted,
  ...(expiresOn ? { expiresOn } : {}),
});
const titleOf = (title: unknown, confirmed: boolean) => ({
  values: { [SIGNER_TITLE]: title },
  confirmed,
});
// PDF 올리기는 업무 계약에만 있다(X10). DB도 같은 조건으로 막는다.
export async function requireBusiness(tx: Tx) {
  const result = await tx.execute(sql`select app_econtract_business() as ok`);
  if (!(result.rows[0] as { ok: boolean }).ok) throw unavailable();
}
function requireSide(kind: Kind, external?: External) {
  // 임원임용계약서 본문에는 법인의 상호와 사업자 정보를 넣을 자리가 없다.
  if (external?.type === "company" && !isExternalKind(kind))
    throw new ContractError("INPUT", "이 서식은 개인과만 쓸 수 있습니다.");
  if (external ? !allowsExternal(kind) : isExternalKind(kind))
    throw new ContractError(
      "INPUT",
      external
        ? "이 서식은 회사 계정이 있는 직원과만 쓸 수 있습니다."
        : "이 서식은 회사 계정이 없는 외부인과만 쓸 수 있습니다.",
    );
}
async function employeeSystem(
  tx: Tx,
  id: string,
  date: string,
  company: string,
  signer: string | null,
) {
  const employee = await employeeAsOf(tx, id, date);
  if (!employee || employee.status === "terminated") throw unavailable();
  return {
    회사명: company,
    "직원 이름": employee.name,
    사번: employee.empNo,
    소속: employee.org?.name ?? "소속 없음",
    입사일: employee.hireDate,
    ...(signer !== null && { "회사 서명자": signer }),
  };
}
// 이 계약에서만 쓰는 본문. 서식과 같은 규칙으로 확인하고 원래 조항과 달라진 곳을 함께 남긴다.
function editedBody(kind: Kind, original: Original, input: unknown) {
  const content = parseContent(kind, input);
  return { content, base: packBase(original, content) };
}
export const requireSize = (snapshot: Snapshot) => {
  if (Buffer.byteLength(JSON.stringify(snapshot)) > 62_000)
    throw new ContractError("INPUT", "고친 본문과 내용이 너무 깁니다. 문구를 줄이세요.");
};
// 오늘부터 센 서명 기한
export async function dueOn(tx: Tx, days: number) {
  if (!Number.isSafeInteger(days) || days < REQUEST_DAYS.min || days > REQUEST_DAYS.max)
    throw new ContractError(
      "INPUT",
      `서명 기한은 ${REQUEST_DAYS.min}~${REQUEST_DAYS.max}일에서 고르세요.`,
    );
  const due = await tx.execute(
    sql`select to_char(app_today() + ${days}::integer, 'YYYY-MM-DD') as due`,
  );
  return (due.rows[0] as { due: string }).due;
}
async function document(tx: Tx, id: string) {
  if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
  const [row] = await tx.select().from(contractDrafts).where(eq(contractDrafts.id, id));
  if (!row) throw unavailable();
  return row;
}

// 초안 작성과 서명 요청. 서명·거절·요청 취소는 signing.ts에 있다.
export class ContractDrafts {
  private readonly templates: ContractTemplates;
  constructor(private readonly keys: () => RecordKeys = econtractKeys) {
    this.templates = new ContractTemplates(keys);
  }

  async create(
    tx: Tx,
    input: {
      employeeId?: string | null;
      employeeUserId?: string | null;
      // 회사 계정이 없는 상대방. 있으면 직원 ID는 받지 않는다.
      external?: unknown;
      // 서약서·동의서처럼 직원 단독 서명 문서(C2)이면 비어 있다.
      companySignerId?: string | null;
      companySignerName?: unknown;
      template: unknown;
      content: unknown;
      // 이 계약에서 고친 본문. 없으면 서식 그대로 쓴다.
      body?: unknown;
    },
  ) {
    await lockTimeline(tx);
    const c = await contractActor(tx);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new ContractError("INPUT", "계약 입력을 확인하세요.");
    const template = await this.templates.resolve(tx, input.template);
    const solo = isSoloKind(template.kind);
    const outside = input.external ? parseExternal(input.external) : undefined;
    requireSide(template.kind, outside);
    const employeeId = input.employeeId ?? null;
    const employeeUserId = input.employeeUserId ?? null;
    if (outside ? employeeId || employeeUserId : !employeeId || !employeeUserId)
      throw unavailable();
    const companySignerId = input.companySignerId ?? null;
    if (solo ? companySignerId !== null : typeof companySignerId !== "string")
      throw new ContractError(
        "INPUT",
        solo ? "이 서식은 회사 서명자 없이 직원만 서명합니다." : "회사 서명자를 고르세요.",
      );
    await parties(tx, employeeId, employeeUserId, companySignerId);
    const signer = companySignerId
      ? await companySigner(tx, companySignerId, input.companySignerName)
      : { name: null, typed: null };
    const body = input.body
      ? editedBody(template.kind, template.content, input.body)
      : { content: template.content };
    const filled = parseFilled(body.content, input.content, template.kind);
    const date = await todayOf(tx);
    const company = (await getTenant(tx)).name;
    const system = outside
      ? externalSystem(template.kind, outside, company, signer.name as string)
      : await employeeSystem(tx, employeeId as string, date, company, signer.name);
    const snapshot: Snapshot = {
      format: 2,
      kind: template.kind,
      template: { id: template.id, name: template.name, revision: template.revision },
      ...body,
      system,
      ...(outside && { external: outside }),
      capturedOn: date,
      ...filled,
    };
    requireSize(snapshot);
    return this.insert(tx, c, {
      employeeId,
      employeeUserId,
      companySignerId,
      signerName: signer.typed,
      snapshot,
    });
  }

  // 올린 PDF로 계약을 만든다(P1~P8). 그림으로 바꾸는 일은 부르는 쪽이 트랜잭션 밖에서 끝낸다.
  async createUpload(
    tx: Tx,
    input: {
      title: unknown;
      signerTitle: unknown;
      external: unknown;
      companySignerId: string;
      companySignerName?: unknown;
      expiresOn?: unknown;
      renewalOf?: unknown;
    },
    file: Converted,
  ) {
    await lockTimeline(tx);
    const c = await contractActor(tx);
    await requireBusiness(tx);
    const external = parseExternal(input.external);
    const expiresOn = parseOptionalDate(input.expiresOn);
    const renewalOf =
      input.renewalOf === undefined || input.renewalOf === null || input.renewalOf === ""
        ? null
        : typeof input.renewalOf === "string" && UUID.test(input.renewalOf)
          ? input.renewalOf
          : (() => {
              throw new ContractError("INPUT", "갱신할 원래 계약을 확인하세요.");
            })();
    await parties(tx, null, null, input.companySignerId);
    const signer = await companySigner(tx, input.companySignerId, input.companySignerName);
    const company = (await getTenant(tx)).name;
    const content = { clauses: [], fields: [] };
    const snapshot: Snapshot = {
      format: 2,
      kind: UPLOAD_KIND,
      template: { id: null, name: parseTitle(input.title), revision: 1 },
      content,
      system: externalSystem(UPLOAD_KIND, external, company, signer.name),
      external,
      upload: uploadOf(file, expiresOn),
      capturedOn: await todayOf(tx),
      ...parseFilled(content, titleOf(input.signerTitle, false)),
    };
    requireSize(snapshot);
    return this.insert(
      tx,
      c,
      {
        employeeId: null,
        employeeUserId: null,
        companySignerId: input.companySignerId,
        signerName: signer.typed,
        snapshot,
        renewal: renewalOf ? { sourceId: renewalOf, note: null } : undefined,
      },
      file,
    );
  }

  // 완료된 계약의 내용을 복사해 갱신용 새 초안을 만든다(E6). 기간 칸만 비우고 당사자·인사 정보는 오늘 기준으로 다시 확인한다.
  async renew(tx: Tx, id: string, noteInput?: unknown) {
    await lockTimeline(tx);
    const c = await contractActor(tx);
    const row = await document(tx, id);
    if (row.status !== "completed")
      throw new ContractError("CONFLICT", "완료된 계약만 갱신 초안을 만들 수 있습니다.");
    const previous = await this.snapshot(tx, c.tenant, row.id, row.revision);
    if (!contractEndDate(previous) || !row.companySignerId)
      throw new ContractError("CONFLICT", "종료일이 있는 계약만 갱신할 수 있습니다.");
    if (previous.upload)
      throw new ContractError("INPUT", "올린 PDF 계약은 새 PDF를 올려 갱신하세요.");
    const note = parseExpiryNote(noteInput);
    try {
      await parties(tx, row.employeeId, row.employeeUserId, row.companySignerId);
    } catch {
      throw new ContractError(
        "CONFLICT",
        previous.external
          ? "회사 서명자가 퇴사했거나 계정을 쓸 수 없어 갱신 초안을 만들 수 없습니다."
          : "직원이나 회사 서명자가 퇴사했거나 계정을 쓸 수 없어 갱신 초안을 만들 수 없습니다.",
      );
    }
    const signer = await companySigner(tx, row.companySignerId, row.companySignerName);
    const date = await todayOf(tx);
    const company = (await getTenant(tx)).name;
    const system = previous.external
      ? externalSystem(previous.kind, previous.external, company, signer.name)
      : await employeeSystem(tx, row.employeeId as string, date, company, signer.name);
    const clear = new Set(periodFieldNames(previous));
    const values = Object.fromEntries(
      Object.entries(previous.values).map(([k, v]) => [k, clear.has(k) ? "" : v]),
    );
    const snapshot: Snapshot = {
      format: 2,
      kind: previous.kind,
      template: previous.template,
      content: previous.content,
      ...(previous.base && { base: previous.base }),
      system,
      ...(previous.external && { external: previous.external }),
      capturedOn: date,
      values,
      confirmed: false,
    };
    requireSize(snapshot);
    return this.insert(tx, c, {
      employeeId: row.employeeId,
      employeeUserId: row.employeeUserId,
      companySignerId: row.companySignerId,
      signerName: signer.typed,
      snapshot,
      renewal: { sourceId: row.id, note },
    });
  }

  private async insert(
    tx: Tx,
    c: { tenant: string; actor: string },
    draft: {
      employeeId: string | null;
      employeeUserId: string | null;
      companySignerId: string | null;
      signerName: string | null;
      snapshot: Snapshot;
      renewal?: { sourceId: string; note: string | null };
    },
    file?: Converted,
  ) {
    const { snapshot, renewal } = draft;
    const id = randomUUID();
    const sealed = seal(snapshot, { tenant: c.tenant, document: id, revision: 1 }, this.keys());
    await tx.transaction(async (sp) => {
      await sp.insert(contractDrafts).values({
        id,
        employeeId: draft.employeeId,
        employeeUserId: draft.employeeUserId,
        companySignerId: draft.companySignerId,
        companySignerName: draft.signerName,
        template: `${snapshot.kind}-v2`,
        revision: 1,
        createdBy: c.actor,
      });
      await sp.insert(contractRevisions).values({
        documentId: id,
        revision: 1,
        sealed,
        externalName: snapshot.external && externalListName(snapshot.external),
        expiresOn: contractEndDate(snapshot),
        createdBy: c.actor,
      });
      await recordAudit(sp, {
        action: "econtract.create",
        targetType: "econtract",
        targetId: id,
        detail: { revision: 1, ...(renewal && { renewedFrom: renewal.sourceId }) },
      });
      await this.addPages(sp, c, id, snapshot, file);
      if (renewal) {
        const actionId = randomUUID();
        const saved = await sp.execute(
          sql`select app_econtract_record_expiry(${actionId}::uuid, ${renewal.sourceId}::uuid, 'renewed', null::date, ${id}::uuid, ${renewal.note}) as ok`,
        );
        if (!(saved.rows[0] as { ok: boolean }).ok)
          throw new ContractError(
            "CONFLICT",
            "이미 만료 처리가 끝났거나 갱신할 수 없는 계약입니다.",
          );
        await recordAudit(sp, {
          action: "econtract.expiry.renew",
          targetType: "econtract",
          targetId: renewal.sourceId,
          detail: { actionId, renewedDocumentId: id },
        });
      }
    });
    return { id, revision: 1 };
  }

  private async addPages(
    sp: Tx,
    c: { tenant: string; actor: string },
    document: string,
    snapshot: Snapshot,
    file?: Converted,
  ) {
    if (!file || !snapshot.upload) return;
    const target = { tenant: c.tenant, document, upload: snapshot.upload.id, actor: c.actor };
    await storePages(
      sp,
      this.keys(),
      target,
      file.pages.map((p) => p.image),
    );
  }

  private async revisionRow(tx: Tx, tenant: string, id: string, revision: number) {
    const [row] = await tx
      .select()
      .from(contractRevisions)
      .where(and(eq(contractRevisions.documentId, id), eq(contractRevisions.revision, revision)));
    if (!row) throw unavailable();
    return {
      expiresOn: row.expiresOn,
      snapshot: readSnapshot(
        unseal<Snapshot>(row.sealed, { tenant, document: id, revision }, this.keys()),
      ),
    };
  }

  private async snapshot(tx: Tx, tenant: string, id: string, revision: number) {
    return (await this.revisionRow(tx, tenant, id, revision)).snapshot;
  }

  async get(tx: Tx, id: string, revision?: number) {
    const c = await contractActor(tx);
    const row = await document(tx, id);
    const number = revision ?? row.revision;
    expectedRevision(number);
    if (number > row.revision) throw unavailable();
    const { snapshot, expiresOn } = await this.revisionRow(tx, c.tenant, row.id, number);
    const summary = await contractViews.summary(tx, row.id);
    if (!summary) throw unavailable();
    await recordView(tx, {
      action: "econtract.view",
      targetType: "econtract",
      targetId: row.id,
      detail: { revision: number },
    });
    return {
      id: row.id,
      employeeId: row.employeeId,
      batchId: row.batchId,
      status: summary.status,
      consentChoice: row.consentChoice,
      revision: number,
      currentRevision: row.revision,
      expiresOn,
      testOnly: true as const,
      notice: NOTICE,
      snapshot,
      summary,
      missing: missingOf(snapshot),
    };
  }

  async revise(
    tx: Tx,
    id: string,
    expected: number,
    input: unknown,
    bodyInput?: unknown,
    externalInput?: unknown,
  ) {
    const { c, row, revision, previous } = await this.reopen(tx, id, expected);
    if (previous.upload)
      throw new ContractError("INPUT", "올린 PDF 계약은 서명 칸을 놓는 화면에서 고치세요.");
    if (bodyInput && previous.legacy)
      throw new ContractError(
        "INPUT",
        "예전 형식의 계약은 본문을 고칠 수 없습니다. 새로 작성하세요.",
      );
    const body = bodyInput
      ? editedBody(previous.kind, unpackBase(previous.content, previous.base), bodyInput)
      : { content: previous.content, base: previous.base };
    // 상대방 정보도 새 판에서만 고친다(W8). 직원과의 계약을 외부인 계약으로 바꿀 수는 없다.
    if (externalInput && !previous.external) throw unavailable();
    const outside = externalInput ? parseExternal(externalInput) : previous.external;
    requireSide(previous.kind, outside);
    const { 회사명, "회사 서명자": signer } = previous.system;
    const next: Snapshot = {
      ...previous,
      ...body,
      ...(outside && {
        external: outside,
        system: externalSystem(previous.kind, outside, 회사명, signer),
      }),
      ...parseFilled(body.content, input, previous.kind),
    };
    return this.append(tx, c, row.id, revision, next);
  }

  // 서명 칸, 계약 이름, 상대방, 종료일을 고치거나 파일을 바꾼다. 내용은 고칠 수 없다(P7).
  async reviseUpload(
    tx: Tx,
    id: string,
    expected: number,
    input: {
      title: unknown;
      signerTitle: unknown;
      external: unknown;
      expiresOn?: unknown;
      marks?: unknown;
      confirmed?: unknown;
    },
    file?: Converted,
  ) {
    const { c, row, revision, previous } = await this.reopen(tx, id, expected);
    if (!previous.upload) throw unavailable();
    const expiresOn =
      "expiresOn" in input ? parseOptionalDate(input.expiresOn) : previous.upload.expiresOn;
    // 파일을 바꾸면 놓은 칸과 확인은 무효다.
    const upload = file
      ? uploadOf(file, expiresOn)
      : {
          ...previous.upload,
          marks: parseMarks(input.marks, previous.upload.pages.length),
          ...(expiresOn ? { expiresOn } : { expiresOn: undefined }),
        };
    const external = parseExternal(input.external);
    const { 회사명, "회사 서명자": signer } = previous.system;
    const next: Snapshot = {
      ...previous,
      template: { ...previous.template, name: parseTitle(input.title) },
      external,
      system: externalSystem(UPLOAD_KIND, external, 회사명, signer),
      upload,
      ...parseFilled(
        previous.content,
        titleOf(input.signerTitle, !file && input.confirmed === true),
      ),
    };
    return this.append(tx, c, row.id, revision, next, file);
  }

  // 고칠 수 있는 계약인지 확인하고 지금 내용을 돌려준다.
  private async reopen(tx: Tx, id: string, expected: number) {
    await lockTimeline(tx);
    const c = await contractActor(tx);
    const row = await document(tx, id);
    expectedRevision(expected);
    // 초안이거나 요청이 끝난 계약(거절·요청 취소·만료)이면 새 판을 만든다.
    const status = (await contractViews.summary(tx, row.id))?.status;
    if (!status) throw unavailable();
    if (!isEditable(status) || row.revision !== expected) throw conflict();
    const revision = nextRevision(expected);
    await parties(tx, row.employeeId, row.employeeUserId, row.companySignerId);
    // 인사 정보는 만들 때의 것을 그대로 둔다. 본문은 고친 것을 보냈을 때만 바꾼다.
    const previous = await this.snapshot(tx, c.tenant, row.id, expected);
    return { c, row, revision, previous };
  }

  private async append(
    tx: Tx,
    c: { tenant: string; actor: string },
    id: string,
    revision: number,
    next: Snapshot,
    file?: Converted,
  ) {
    requireSize(next);
    const sealed = seal(next, { tenant: c.tenant, document: id, revision }, this.keys());
    await tx.transaction(async (sp) => {
      await this.addPages(sp, c, id, next, file);
      await sp.insert(contractRevisions).values({
        documentId: id,
        revision,
        sealed,
        externalName: next.external && externalListName(next.external),
        expiresOn: contractEndDate(next),
        createdBy: c.actor,
      });
      await recordAudit(sp, {
        action: "econtract.revise",
        targetType: "econtract",
        targetId: id,
        detail: { revision },
      });
      await sp
        .update(contractDrafts)
        .set({ revision, status: "draft" })
        .where(eq(contractDrafts.id, id));
    });
    return { id, revision };
  }

  // 관리하는 사람이 보는 한 쪽. 열 때마다 남긴다.
  async page(tx: Tx, id: string, page: number) {
    const c = await contractActor(tx);
    const row = await document(tx, id);
    const snapshot = await this.snapshot(tx, c.tenant, row.id, row.revision);
    const image = await loadPage(tx, this.keys(), c.tenant, row.id, snapshot.upload, page);
    await recordView(tx, pageView(row.id, row.revision, page));
    return image;
  }

  // 요청하면 내용·당사자·순서(회사 → 직원)·기한이 고정된다.
  async request(tx: Tx, id: string, expected: number, days: number) {
    await lockTimeline(tx);
    const c = await contractActor(tx);
    const row = await document(tx, id);
    expectedRevision(expected);
    if (row.status !== "draft" || row.revision !== expected) throw conflict();
    const due = await dueOn(tx, days);
    const summary = await contractViews.summary(tx, row.id);
    if (!summary?.partiesOk)
      throw new ContractError(
        "CONFLICT",
        row.companySignerId
          ? "직원이나 회사 서명자가 퇴사했거나 계정을 쓸 수 없습니다. 이 초안을 취소하고 새로 작성하세요."
          : "직원이 퇴사했거나 계정을 쓸 수 없습니다. 이 초안을 취소하고 새로 작성하세요.",
      );
    if (row.companySignerId && !summary.signerName)
      throw new ContractError(
        "CONFLICT",
        "회사 서명자의 이름이 없는 예전 초안입니다. 이 초안을 취소하고 새로 작성하세요.",
      );
    const snapshot = await this.snapshot(tx, c.tenant, row.id, expected);
    const missing = missingOf(snapshot);
    if (missing.length)
      throw new ContractError("INPUT", `빠진 항목을 채운 뒤 요청하세요: ${missing.join(", ")}`);
    await requirePrintable(snapshot);
    // 빠지거나 바뀐 쪽이 있으면 요청하지 않는다. 마지막 서명에서야 알게 되는 일을 막는다.
    for (const page of snapshot.upload?.pages.keys() ?? [])
      await loadPage(tx, this.keys(), c.tenant, row.id, snapshot.upload, page + 1);
    const nextStatus = row.companySignerId ? "requested" : "company_signed";
    await tx.transaction(async (sp) => {
      await sp
        .insert(contractRequests)
        .values({ documentId: row.id, revision: expected, dueOn: due, createdBy: c.actor });
      await recordAudit(sp, {
        action: "econtract.request",
        targetType: "econtract",
        targetId: row.id,
        detail: { revision: expected, dueOn: due },
      });
      await sp
        .update(contractDrafts)
        .set({ status: nextStatus })
        .where(eq(contractDrafts.id, row.id));
    });
    return { id: row.id, dueOn: due };
  }

  async cancel(tx: Tx, id: string, expected: number) {
    await lockTimeline(tx);
    await contractActor(tx);
    const row = await document(tx, id);
    expectedRevision(expected);
    if (row.status !== "draft" || row.revision !== expected) throw conflict();
    await tx.transaction(async (sp) => {
      await recordAudit(sp, {
        action: "econtract.cancel",
        targetType: "econtract",
        targetId: row.id,
        detail: { revision: expected },
      });
      await sp
        .update(contractDrafts)
        .set({ status: "cancelled" })
        .where(eq(contractDrafts.id, row.id));
    });
  }
}
