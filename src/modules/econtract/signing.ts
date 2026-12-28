import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { desc, eq, sql } from "drizzle-orm";
import { EnvError, econtractKeys, identityCheckMode, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import {
  type AuthError,
  confirmPassword,
  myEmployeeId,
  recordAudit,
  recordAudits,
  recordView,
  SecondFactor,
  type Session,
} from "@/modules/auth";
import { type RecordCards, recordCards } from "@/modules/hris";
import { requireSubscribed } from "@/modules/subscription";
import type { ContractStatus, ReceivedContract } from "./client";
import { type ConsentChoice, isConsentKind } from "./content";
import { type Envelope, seal, unseal } from "./crypto";
import { ContractDocuments } from "./documents";
import { pageView } from "./drafts";
import { compareKakaoPhone, type KakaoPhoneCheck, parseEmail, parsePhone } from "./external-party";
import { closureAddress, hashOf, type SignatureRecord, signatureAddress } from "./records";
import { contractClosures, contractRequests, contractSignatures } from "./schema";
import { type Party, parseReason, parseSignature, type Signature } from "./signature";
import { counterpartName, readSnapshot, type Snapshot } from "./snapshot";
import { ContractError, expectedRevision, NOTICE, UUID } from "./terms";
import { loadPage } from "./upload-pages";

// 휴대폰 본인인증을 쓸 수 있는지. 지금은 시험용뿐이라 운영에서는 항상 거짓이다.
// 설정이 틀리면 서명만 막고 열람과 거절은 그대로 둔다.
export function identityAvailable() {
  try {
    return identityCheckMode() === "mock";
  } catch (error) {
    if (error instanceof EnvError) return false;
    throw error;
  }
}

export type Client = { ip: string | null; browser: string };
const SIZE = 20;
const unavailable = () =>
  new ContractError("NOT_FOUND", "계약을 찾을 수 없거나 볼 수 있는 상태가 아닙니다.");
const conflict = () =>
  new ContractError(
    "CONFLICT",
    "이미 처리됐거나 요청이 끝난 계약입니다. 화면을 새로고침해 확인하세요.",
  );

export function clientOf(headers: Headers): Client {
  const ip = headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "";
  const agent = headers.get("user-agent") ?? "";
  const find = (names: [string, RegExp][]) => names.find(([, test]) => test.test(agent))?.[0];
  const browser = find([
    ["Edge", /Edg(e|A|iOS)?\//],
    ["Samsung Internet", /SamsungBrowser\//],
    ["Firefox", /Firefox\/|FxiOS\//],
    ["Chrome", /Chrome\/|CriOS\//],
    ["Safari", /Safari\//],
  ]);
  const system = find([
    ["Android", /Android/],
    ["iOS", /iPhone|iPad/],
    ["Windows", /Windows/],
    ["macOS", /Mac OS X/],
    ["Linux", /Linux/],
  ]);
  return {
    ip: isIP(ip) ? ip : null,
    browser: `${browser ?? "알 수 없는 브라우저"} · ${system ?? "알 수 없는 기기"}`,
  };
}
async function tenantOf(tx: Tx) {
  await requireSubscribed(tx, "econtract");
  const result = await tx.execute(sql`select app_tenant_id() as tenant`);
  return (result.rows[0] as { tenant: string }).tenant;
}
type SignInput = {
  consent: unknown;
  signature: unknown;
  password: string;
  phoneCheck: unknown;
  code: unknown;
};
export type WaitingBatch = {
  id: string;
  template: string;
  requestedOn: string;
  dueOn: string;
  waiting: number;
};
type BatchDocument = {
  id: string;
  size: number;
  requestedOn: string;
  dueOn: string;
  status: ContractStatus;
  signersOk: boolean;
  sealed: Envelope;
};
async function received(tx: Tx, id: string | null, page: number) {
  const result = await tx.execute(
    sql`select id, employee_name as "employeeName", template, status, revision, party,
      requested_on as "requestedOn", due_on as "dueOn", turn, signers_ok as "signersOk", external
      from app_econtract_received(${id}::uuid, ${SIZE + 1}, ${(page - 1) * SIZE})`,
  );
  return result.rows as ReceivedContract[];
}

const signed = (
  party: Party,
  name: string,
  signature: Signature,
  client: Client,
  checks: SignatureRecord["checks"] = {
    password: true,
    phone: "mock",
    secondFactor: party === "company",
  },
): Omit<SignatureRecord, "hash"> => ({
  format: 1,
  party,
  name,
  signature,
  ...client,
  checks,
});
const signAudit = (id: string, revision: number, party: Party, batch?: string) => ({
  action: "econtract.sign",
  targetType: "econtract",
  targetId: id,
  detail: { revision, party, ...(batch && { batch }) },
});

// 받은 계약의 열람·서명·거절과 HR의 요청 취소. 누가 무엇을 할 수 있는지는 DB 함수가 다시 확인한다.
export class ContractSigning {
  constructor(
    private readonly keys: () => RecordKeys = econtractKeys,
    private readonly secondFactor: SecondFactor = new SecondFactor(),
    private readonly cards: RecordCards = recordCards,
  ) {}

  // 직원이 서명 화면에서 입력한 카카오톡 번호를 본인의 인사기록카드(basic.phone)와 대조한다(PRD 5.8 v1.30.85).
  // 서명 차례인 본인 계약에서만 허용하며, 원문 번호는 돌려주지 않고 대조 결과만 돌려준다.
  async checkEmployeePhone(
    tx: Tx,
    id: string,
    phoneInput: unknown,
  ): Promise<{ match: KakaoPhoneCheck }> {
    await tenantOf(tx);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    const [contract] = await received(tx, id, 1);
    if (
      contract?.party !== "employee" ||
      contract.external ||
      !contract.turn ||
      !contract.signersOk
    )
      throw unavailable();
    const phone = parsePhone(phoneInput);
    const empId = await myEmployeeId(tx);
    const lookup = empId ? await this.cards.contactFor(tx, empId, ["phone"]) : null;
    if (!lookup || lookup.status === "unavailable") return { match: "unregistered" };
    if (lookup.status === "error") return { match: "unverified" };
    return { match: compareKakaoPhone(phone, lookup.phone) };
  }

  // 직원이 서명 화면에서 명시적으로 요청할 때만 본인의 인사기록 개인 이메일을 불러온다(SSR 선노출 방지).
  async employeePersonalEmail(tx: Tx, id: string): Promise<{ email: string | null }> {
    await tenantOf(tx);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    const [contract] = await received(tx, id, 1);
    if (
      contract?.party !== "employee" ||
      contract.external ||
      !contract.turn ||
      !contract.signersOk
    )
      throw unavailable();
    const empId = await myEmployeeId(tx);
    const lookup = empId ? await this.cards.contactFor(tx, empId, ["personalEmail"]) : null;
    return { email: lookup?.status === "ok" ? lookup.personalEmail : null };
  }

  async list(tx: Tx, page = 1) {
    await tenantOf(tx);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      throw new ContractError("INPUT", "쪽 번호를 확인하세요.");
    const rows = await received(tx, null, page);
    return { rows: rows.slice(0, SIZE), page, more: rows.length > SIZE };
  }

  // 당사자에게 보이는 계약 한 건. hash는 저장된 내용에서 바로 계산한다.
  private async open(tx: Tx, id: string) {
    const tenant = await tenantOf(tx);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    const [contract] = await received(tx, id, 1);
    if (!contract) throw unavailable();
    const content = await tx.execute(
      sql`select revision, sealed from app_econtract_received_content(${id}::uuid)`,
    );
    const row = content.rows[0] as { revision: number; sealed: Envelope } | undefined;
    if (!row) throw unavailable();
    const stored = unseal<Snapshot>(
      row.sealed,
      { tenant, document: contract.id, revision: row.revision },
      this.keys(),
    );
    const signed = await tx.execute(
      sql`select party, signed_at as "signedAt", sealed from app_econtract_received_signatures(${id}::uuid)`,
    );
    const signatures = (
      signed.rows as { party: Party; signedAt: string | Date; sealed: Envelope }[]
    ).map((s) => ({
      signedAt: new Date(s.signedAt),
      record: unseal<SignatureRecord>(
        s.sealed,
        signatureAddress(tenant, contract.id, s.party, contract.revision),
        this.keys(),
      ),
    }));
    const snapshot = readSnapshot(stored);
    return {
      tenant,
      contract,
      snapshot,
      signatures,
      hash: hashOf(contract.id, contract.revision, stored),
      name:
        contract.party === "company" ? snapshot.system["회사 서명자"] : counterpartName(snapshot),
    };
  }

  async get(tx: Tx, id: string) {
    const { contract, snapshot, signatures, name } = await this.open(tx, id);
    await recordView(tx, {
      action: "econtract.view",
      targetType: "econtract",
      targetId: contract.id,
      detail: { revision: contract.revision },
    });
    return {
      ...contract,
      name,
      // 원래 서식과 달라진 곳은 회사 서명자에게만 보인다(V4).
      snapshot: contract.party === "company" ? snapshot : { ...snapshot, base: undefined },
      notice: NOTICE,
      // 상대방의 접속 정보는 보여 주지 않는다.
      consentChoice:
        signatures.find((s) => s.record.party === "employee")?.record.consentChoice ?? null,
      signatures: signatures.map(({ signedAt, record }) => ({
        party: record.party,
        name: record.name,
        signature: record.signature,
        consentChoice: record.consentChoice,
        signedAt,
      })),
    };
  }

  // 받은 사람이 보는 한 쪽. 외부인은 계정이 없어 기록을 부르는 쪽이 남긴다.
  async page(tx: Tx, id: string, page: number) {
    const { tenant, contract, snapshot } = await this.open(tx, id);
    const image = await loadPage(tx, this.keys(), tenant, contract.id, snapshot.upload, page);
    await recordView(tx, pageView(contract.id, contract.revision, page));
    return { image, revision: contract.revision };
  }

  // 인증 실패는 AuthError로 돌려준다. 실패 횟수가 남도록 부르는 쪽이 커밋한 뒤 던진다.
  async sign(
    tx: Tx,
    session: Session,
    input: {
      id: string;
      expectedRevision: number;
      // 서명본을 받을 메일. 직원만 정한다(D3).
      deliverTo?: unknown;
      // 완료 안내를 카카오톡으로도 받을 휴대폰 번호. 직원만 정한다(D6).
      kakaoPhone?: unknown;
      // 동의서 서명 시 동의함·동의하지 않음 선택(C4). 동의서에만 필수다.
      consentChoice?: unknown;
    } & SignInput,
    client: Client,
  ): Promise<AuthError | { id: string; completed: boolean }> {
    return this.finish(tx, input, async ({ contract: { party }, snapshot, name }) => {
      const chosen = party === "employee" && (input.deliverTo ?? null) !== null;
      const deliverTo = chosen ? { deliverTo: parseEmail(input.deliverTo) } : {};
      const wantsKakao = party === "employee" && (input.kakaoPhone ?? null) !== null;
      let kakao: { kakaoPhone: string; kakaoPhoneCheck: KakaoPhoneCheck } | Record<string, never> =
        {};
      if (wantsKakao) {
        const phone = parsePhone(input.kakaoPhone);
        const empId = await myEmployeeId(tx);
        const lookup = empId ? await this.cards.contactFor(tx, empId, ["phone"]) : null;
        const kakaoPhoneCheck: KakaoPhoneCheck =
          !lookup || lookup.status === "unavailable"
            ? "unregistered"
            : lookup.status === "error"
              ? "unverified"
              : compareKakaoPhone(phone, lookup.phone);
        kakao = { kakaoPhone: phone, kakaoPhoneCheck };
      }
      let consent: { consentChoice: ConsentChoice } | Record<string, never> = {};
      if (party === "employee" && isConsentKind(snapshot.kind)) {
        if (input.consentChoice !== "agreed" && input.consentChoice !== "declined")
          throw new ContractError("INPUT", "동의함 또는 동의하지 않음을 선택해 주세요.");
        consent = { consentChoice: input.consentChoice };
      } else if (input.consentChoice !== undefined && input.consentChoice !== null) {
        throw new ContractError("INPUT", "이 문서에는 동의 선택 항목이 없습니다.");
      }
      const signature = await this.confirm(tx, session, party, name, input);
      return "type" in signature
        ? { ...signed(party, name, signature, client), ...deliverTo, ...kakao, ...consent }
        : signature;
    });
  }

  // 외부인의 서명. 비밀번호와 로그인이 없어 서명 직전에 본인 확인을 다시 한다(W6). check가 틀리면 까닭을 값으로 돌려준다.
  async signExternal(
    tx: Tx,
    input: { id: string; expectedRevision: number; consent: unknown; signature: unknown },
    client: Client,
    check: (snapshot: Snapshot) => Promise<ContractError | null>,
  ) {
    return this.finish(tx, input, async ({ contract, snapshot, name }) => {
      if (!contract.external || contract.party !== "employee") throw unavailable();
      const signature = this.agreed(input, name);
      const checks = { password: false, phone: "mock", secondFactor: false, link: true } as const;
      return (await check(snapshot)) ?? signed("employee", name, signature, client, checks);
    });
  }

  // 차례와 내용을 확인하고, 본인 확인을 통과하면 서명을 저장한다.
  private async finish<E extends Error>(
    tx: Tx,
    input: { id: string; expectedRevision: number },
    confirm: (
      opened: Awaited<ReturnType<ContractSigning["open"]>>,
    ) => Promise<E | Omit<SignatureRecord, "hash">>,
  ): Promise<E | { id: string; completed: boolean }> {
    await lockTimeline(tx);
    expectedRevision(input.expectedRevision);
    const opened = await this.open(tx, input.id);
    const { tenant, contract, signatures, hash } = opened;
    const { id, revision, party } = contract;
    if (revision !== input.expectedRevision || !contract.turn) throw conflict();
    if (!contract.signersOk)
      throw new ContractError(
        "CONFLICT",
        "서명자의 계정을 쓸 수 없어 서명할 수 없습니다. 회사의 계약 담당자에게 알려 주세요.",
      );
    // 앞사람이 서명한 내용과 다르면 서명을 받지 않는다.
    if (signatures.some((s) => s.record.hash !== hash))
      throw new ContractError(
        "CONFLICT",
        "앞서 서명한 내용과 달라 서명할 수 없습니다. 회사의 계약 담당자에게 알려 주세요.",
      );
    const record = await confirm(opened);
    if (record instanceof Error) return record;
    await tx.transaction(async (sp) => {
      await this.store(sp, tenant, id, revision, { ...record, hash });
      await recordAudit(sp, signAudit(id, revision, party));
    });
    // 마지막 서명과 함께 완료 PDF를 만든다. 만들지 못하면 서명도 되돌아간다(S10).
    if (party === "employee") await new ContractDocuments(this.keys).create(tx, id);
    return { id, completed: party === "employee" };
  }

  private agreed(input: { consent: unknown; signature: unknown }, name: string) {
    if (input.consent !== true)
      throw new ContractError("INPUT", "내용을 확인하고 서명에 동의해 주세요.");
    const signature = parseSignature(input.signature, name);
    if (!identityAvailable())
      throw new ContractError("CONFLICT", "휴대폰 본인인증을 쓸 수 없어 서명할 수 없습니다.");
    return signature;
  }

  // 동의·서명·본인 확인. 인증이 틀리면 AuthError를 돌려주고, 맞으면 서명을 돌려준다.
  private async confirm(
    tx: Tx,
    session: Session,
    party: Party,
    name: string,
    input: SignInput,
  ): Promise<AuthError | Signature> {
    const signature = this.agreed(input, name);
    if (input.phoneCheck !== "mock")
      throw new ContractError("INPUT", "시험용 휴대폰 인증을 먼저 하세요.");
    // 회사 서명은 번호를 새로 넣거나, 이 로그인에서 넣은 지 10분 안이어야 한다.
    const code = typeof input.code === "string" && input.code ? input.code : null;
    if (party === "company" && !code && !(await this.secondFactor.recentUntil(tx, session)))
      throw new ContractError(
        "INPUT",
        "인증 앱의 번호를 입력하세요. 이번 로그인에서 번호를 넣은 지 10분 안일 때만 생략할 수 있습니다.",
      );
    return (
      (await confirmPassword(tx, session, input.password)) ??
      (party === "company" && code ? await this.secondFactor.verify(tx, session, code) : null) ??
      signature
    );
  }

  // 계약 하나의 서명을 저장한다. 차례와 서명자는 DB 함수가 다시 확인한다.
  private async store(
    sp: Tx,
    tenant: string,
    id: string,
    revision: number,
    record: SignatureRecord,
  ) {
    const { party } = record;
    const sealed = seal(record, signatureAddress(tenant, id, party, revision), this.keys());
    const result = await sp.execute(
      sql`select app_econtract_sign(${id}::uuid, ${revision}::integer, ${party}, ${JSON.stringify(sealed)}::jsonb, ${record.consentChoice ?? null}) as ok`,
    );
    if (!(result.rows[0] as { ok: boolean }).ok) throw conflict();
  }

  // 회사 서명을 기다리는 일괄 등록 묶음
  async batches(tx: Tx) {
    await tenantOf(tx);
    const result = await tx.execute(
      sql`select id, template, requested_on as "requestedOn", due_on as "dueOn", waiting from app_econtract_batches_waiting()`,
    );
    return result.rows as WaitingBatch[];
  }

  // 회사 서명자가 받은 묶음. 본문이 모두 같은지 여기서 확인한다.
  private async openBatch(tx: Tx, id: string) {
    const tenant = await tenantOf(tx);
    const result =
      typeof id === "string" && UUID.test(id)
        ? await tx.execute(
            sql`select id, size, requested_on as "requestedOn", due_on as "dueOn", status, signers_ok as "signersOk", sealed
              from app_econtract_batch_received(${id}::uuid)`,
          )
        : { rows: [] };
    const rows = result.rows as BatchDocument[];
    if (!rows.length) throw unavailable();
    const items = rows.map(({ sealed, ...row }) => {
      const stored = unseal<Snapshot>(
        sealed,
        { tenant, document: row.id, revision: 1 },
        this.keys(),
      );
      return { ...row, snapshot: readSnapshot(stored), hash: hashOf(row.id, 1, stored) };
    });
    // 공통 본문은 한 번만 보여 주므로 하나라도 다르면 묶어서 서명할 수 없다.
    const common = ({ snapshot: s }: (typeof items)[number]) =>
      JSON.stringify([
        s.kind,
        s.template,
        s.content,
        s.base,
        s.system.회사명,
        s.system["회사 서명자"],
      ]);
    if (items.some((item) => common(item) !== common(items[0])))
      throw new ContractError(
        "CONFLICT",
        "계약마다 본문이 달라 한 번에 서명할 수 없습니다. 하나씩 열어 서명하세요.",
      );
    const batch = id.toLowerCase();
    const waiting = items.filter((item) => item.status === "requested" && item.signersOk);
    const digest = createHash("sha256")
      .update(JSON.stringify([batch, waiting.map((item) => [item.id, item.hash])]))
      .digest("hex");
    return { tenant, batch, items, waiting, digest };
  }

  async batch(tx: Tx, id: string) {
    const { batch, items, waiting, digest } = await this.openBatch(tx, id);
    const [{ snapshot, size, requestedOn, dueOn }] = items;
    await recordView(tx, {
      action: "econtract.batch.view",
      targetType: "econtract_batch",
      targetId: batch,
      detail: { count: items.length },
    });
    return {
      id: batch,
      size,
      requestedOn,
      dueOn,
      template: snapshot.template,
      content: snapshot.content,
      name: snapshot.system["회사 서명자"],
      digest,
      waiting: waiting.length,
      rows: items.map(({ id: document, status, signersOk, snapshot: { system, values } }) => ({
        id: document,
        status,
        signersOk,
        system,
        values,
      })),
    };
  }

  // 화면에서 본 목록 그대로일 때만 모두 서명한다. 하나라도 저장하지 못하면 전부 되돌린다(X16).
  async signBatch(
    tx: Tx,
    session: Session,
    input: { id: string; digest: unknown } & SignInput,
    client: Client,
  ): Promise<AuthError | { id: string; signed: number }> {
    await lockTimeline(tx);
    const { tenant, batch, waiting, digest } = await this.openBatch(tx, input.id);
    if (!waiting.length) throw conflict();
    if (input.digest !== digest)
      throw new ContractError(
        "CONFLICT",
        "화면을 연 뒤 서명할 계약이 바뀌었습니다. 새로고침해 전원의 내용을 다시 확인하세요.",
      );
    const name = waiting[0].snapshot.system["회사 서명자"];
    const signature = await this.confirm(tx, session, "company", name, input);
    if (!("type" in signature)) return signature;
    const record = signed("company", name, signature, client);
    await tx.transaction(async (sp) => {
      for (const item of waiting)
        await this.store(sp, tenant, item.id, 1, { ...record, hash: item.hash, batch });
      await recordAudits(sp, [
        {
          action: "econtract.batch.sign",
          targetType: "econtract_batch",
          targetId: batch,
          detail: { count: waiting.length },
        },
        ...waiting.map((item) => signAudit(item.id, 1, "company", batch)),
      ]);
    });
    return { id: batch, signed: waiting.length };
  }

  // HR이 묶음에서 아직 끝나지 않은 요청을 사유 하나로 모두 취소한다(B9).
  async recallBatch(tx: Tx, id: string, reason: unknown) {
    await lockTimeline(tx);
    const tenant = await tenantOf(tx);
    const text = parseReason(reason);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    const found = await tx.execute(
      sql`select id from app_econtract_batch_rows(${id}::uuid)
        where revision = 1 and status in ('requested', 'company_signed')`,
    );
    const rows = found.rows as { id: string }[];
    if (!rows.length)
      throw new ContractError("CONFLICT", "취소할 요청이 없습니다. 화면을 새로고침해 확인하세요.");
    await tx.transaction(async (sp) => {
      for (const row of rows) await this.close(sp, tenant, row.id, 1, "recall", text);
      await recordAudit(sp, {
        action: "econtract.batch.recall",
        targetType: "econtract_batch",
        targetId: id,
        detail: { count: rows.length },
      });
    });
    return { id: id.toLowerCase(), recalled: rows.length };
  }

  async decline(tx: Tx, id: string, expected: number, reason: unknown) {
    await lockTimeline(tx);
    const tenant = await tenantOf(tx);
    expectedRevision(expected);
    const text = parseReason(reason);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    const [contract] = await received(tx, id, 1);
    if (!contract) throw unavailable();
    return this.close(tx, tenant, contract.id, expected, "decline", text);
  }

  async recall(tx: Tx, id: string, expected: number, reason: unknown) {
    await lockTimeline(tx);
    const tenant = await tenantOf(tx);
    expectedRevision(expected);
    const text = parseReason(reason);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    return this.close(tx, tenant, id.toLowerCase(), expected, "recall", text);
  }

  private async close(
    tx: Tx,
    tenant: string,
    id: string,
    revision: number,
    kind: "decline" | "recall",
    reason: string,
  ) {
    const sealed = JSON.stringify(
      seal({ reason }, closureAddress(tenant, id, revision), this.keys()),
    );
    await tx.transaction(async (sp) => {
      const result = await sp.execute(
        kind === "decline"
          ? sql`select app_econtract_decline(${id}::uuid, ${revision}::integer, ${sealed}::jsonb) as ok`
          : sql`select app_econtract_recall(${id}::uuid, ${revision}::integer, ${sealed}::jsonb) as ok`,
      );
      if (!(result.rows[0] as { ok: boolean }).ok) throw conflict();
      await recordAudit(sp, {
        action: `econtract.${kind}`,
        targetType: "econtract",
        targetId: id,
        detail: { revision },
      });
    });
    return { id };
  }

  // HR이 보는 요청별 서명 기록. 최근 요청이 먼저다. 범위 밖이면 RLS가 빈 목록을 준다.
  async rounds(tx: Tx, id: string) {
    const tenant = await tenantOf(tx);
    if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
    const requests = await tx
      .select()
      .from(contractRequests)
      .where(eq(contractRequests.documentId, id))
      .orderBy(desc(contractRequests.revision));
    const signatures = await tx
      .select()
      .from(contractSignatures)
      .where(eq(contractSignatures.documentId, id))
      .orderBy(contractSignatures.signedAt);
    const closures = await tx
      .select()
      .from(contractClosures)
      .where(eq(contractClosures.documentId, id));
    return requests.map(({ documentId, revision, createdAt, dueOn }) => {
      const closure = closures.find((c) => c.revision === revision);
      return {
        revision,
        requestedAt: createdAt,
        dueOn,
        signatures: signatures
          .filter((s) => s.revision === revision)
          .map((s) => {
            const { signature, hash, ...record } = unseal<SignatureRecord>(
              s.sealed,
              signatureAddress(tenant, documentId, s.party, revision),
              this.keys(),
            );
            return { ...record, signature, hash, signedAt: s.signedAt };
          }),
        closure: closure && {
          kind: closure.kind,
          at: closure.closedAt,
          reason: unseal<{ reason: string }>(
            closure.sealed,
            closureAddress(tenant, documentId, revision),
            this.keys(),
          ).reason,
        },
      };
    });
  }
}
