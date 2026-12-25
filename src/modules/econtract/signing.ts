import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { desc, eq, sql } from "drizzle-orm";
import { EnvError, econtractKeys, identityCheckMode, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import {
  type AuthError,
  confirmPassword,
  recordAudit,
  recordView,
  SecondFactor,
  type Session,
} from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import type { ReceivedContract } from "./client";
import { type Envelope, seal, unseal } from "./crypto";
import { contractClosures, contractRequests, contractSignatures } from "./schema";
import { type Party, parseReason, parseSignature, type Signature } from "./signature";
import { readSnapshot, type Snapshot } from "./snapshot";
import { ContractError, expectedRevision, NOTICE, UUID } from "./terms";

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
// 서명 한 건의 기록(S9). 통째로 암호화한다.
type SignatureRecord = {
  format: 1;
  party: Party;
  name: string;
  signature: Signature;
  // 서명한 판의 내용 해시. 두 사람이 같은 내용에 서명했는지 확인한다.
  hash: string;
  // 신뢰 프록시를 정하기 전에는 요청 머리글의 주소라 참고용이다.
  ip: string | null;
  browser: string;
  checks: { password: true; phone: "mock"; secondFactor: boolean };
};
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
const hashOf = (id: string, revision: number, snapshot: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(["econtract-content-v1", id.toLowerCase(), revision, snapshot]))
    .digest("hex");
async function tenantOf(tx: Tx) {
  await requireSubscribed(tx, "econtract");
  const result = await tx.execute(sql`select app_tenant_id() as tenant`);
  return (result.rows[0] as { tenant: string }).tenant;
}
async function received(tx: Tx, id: string | null, page: number) {
  const result = await tx.execute(
    sql`select id, employee_name as "employeeName", template, status, revision, party,
      requested_on as "requestedOn", due_on as "dueOn", turn, signers_ok as "signersOk"
      from app_econtract_received(${id}::uuid, ${SIZE + 1}, ${(page - 1) * SIZE})`,
  );
  return result.rows as ReceivedContract[];
}
const signatureAddress = (tenant: string, id: string, party: Party, revision: number) => ({
  tenant,
  document: `signature:${party}:${id}`,
  revision,
});
const closureAddress = (tenant: string, id: string, revision: number) => ({
  tenant,
  document: `closure:${id}`,
  revision,
});

// 받은 계약의 열람·서명·거절과 HR의 요청 취소. 누가 무엇을 할 수 있는지는 DB 함수가 다시 확인한다.
export class ContractSigning {
  constructor(
    private readonly keys: () => RecordKeys = econtractKeys,
    private readonly secondFactor: SecondFactor = new SecondFactor(),
  ) {}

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
      name: snapshot.system[contract.party === "company" ? "회사 서명자" : "직원 이름"],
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
      snapshot,
      notice: NOTICE,
      // 상대방의 접속 정보는 보여 주지 않는다.
      signatures: signatures.map(({ signedAt, record }) => ({
        party: record.party,
        name: record.name,
        signature: record.signature,
        signedAt,
      })),
    };
  }

  // 인증 실패는 AuthError로 돌려준다. 실패 횟수가 남도록 부르는 쪽이 커밋한 뒤 던진다.
  async sign(
    tx: Tx,
    session: Session,
    input: {
      id: string;
      expectedRevision: number;
      consent: unknown;
      signature: unknown;
      password: string;
      phoneCheck: unknown;
      code: unknown;
    },
    client: Client,
  ): Promise<AuthError | { id: string; completed: boolean }> {
    await lockTimeline(tx);
    expectedRevision(input.expectedRevision);
    const { tenant, contract, signatures, hash, name } = await this.open(tx, input.id);
    const { id, revision, party } = contract;
    if (revision !== input.expectedRevision || !contract.turn) throw conflict();
    if (!contract.signersOk)
      throw new ContractError(
        "CONFLICT",
        "회사 서명자나 직원의 계정을 쓸 수 없어 서명할 수 없습니다. HR 담당자에게 알려 주세요.",
      );
    if (input.consent !== true)
      throw new ContractError("INPUT", "내용을 확인하고 서명에 동의해 주세요.");
    const signature = parseSignature(input.signature, name);
    // 앞사람이 서명한 내용과 다르면 서명을 받지 않는다.
    if (signatures.some((s) => s.record.hash !== hash))
      throw new ContractError(
        "CONFLICT",
        "앞서 서명한 내용과 달라 서명할 수 없습니다. HR 담당자에게 알려 주세요.",
      );
    if (!identityAvailable())
      throw new ContractError("CONFLICT", "휴대폰 본인인증을 쓸 수 없어 서명할 수 없습니다.");
    if (input.phoneCheck !== "mock")
      throw new ContractError("INPUT", "시험용 휴대폰 인증을 먼저 하세요.");
    if (party === "company" && typeof input.code !== "string")
      throw new ContractError("INPUT", "인증 앱의 번호를 입력하세요.");
    const refused =
      (await confirmPassword(tx, session, input.password)) ??
      (party === "company"
        ? await this.secondFactor.verify(tx, session, String(input.code))
        : null);
    if (refused) return refused;
    const record: SignatureRecord = {
      format: 1,
      party,
      name,
      signature,
      hash,
      ...client,
      checks: { password: true, phone: "mock", secondFactor: party === "company" },
    };
    const sealed = seal(record, signatureAddress(tenant, id, party, revision), this.keys());
    await tx.transaction(async (sp) => {
      const result = await sp.execute(
        sql`select app_econtract_sign(${id}::uuid, ${revision}::integer, ${party}, ${JSON.stringify(sealed)}::jsonb) as ok`,
      );
      if (!(result.rows[0] as { ok: boolean }).ok) throw conflict();
      await recordAudit(sp, {
        action: "econtract.sign",
        targetType: "econtract",
        targetId: id,
        detail: { revision, party },
      });
    });
    return { id, completed: party === "employee" };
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
