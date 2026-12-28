import { createHash, randomBytes, randomUUID } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { econtractKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { recordAudit } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import { type Envelope, sealBytes, unseal, unsealBytes } from "./crypto";
import { contractPdf, type SignedParty, stampCopy } from "./pdf";
import { closureAddress, hashOf, type SignatureRecord, signatureAddress } from "./records";
import { contractDeliveries } from "./schema";
import { type Party, parseReason } from "./signature";
import { readSnapshot, type Snapshot } from "./snapshot";
import { ContractError, UUID } from "./terms";
import { loadPage } from "./upload-pages";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const unavailable = () =>
  new ContractError("NOT_FOUND", "완료 문서를 찾을 수 없거나 볼 권한이 없습니다.");
const broken = () =>
  new ContractError(
    "CRYPTO",
    "보관된 문서가 기록과 달라 내줄 수 없습니다. 담당자에게 확인을 요청하세요.",
  );
const fileAddress = (tenant: string, id: string) => ({
  tenant,
  document: `document:${id}`,
  revision: 1,
});
async function tenantOf(tx: Tx, id: string) {
  await requireSubscribed(tx, "econtract");
  if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
  const result = await tx.execute(sql`select app_tenant_id() as tenant`);
  return (result.rows[0] as { tenant: string }).tenant;
}

export type DocumentInfo = {
  role: Party | "hr";
  number: string | null;
  reasonRequired: boolean;
};

// 완료 PDF의 생성·내려받기·확인(U1~U7). 볼 자격은 DB 함수가 다시 확인한다.
export class ContractDocuments {
  constructor(private readonly keys: () => RecordKeys = econtractKeys) {}

  // 완료되지 않았거나 볼 수 없으면 null
  async info(tx: Tx, id: string): Promise<DocumentInfo | null> {
    await tenantOf(tx, id);
    const result = await tx.execute(
      sql`select role, number, reason_required as "reasonRequired" from app_econtract_document_info(${id}::uuid)`,
    );
    return (result.rows[0] as DocumentInfo | undefined) ?? null;
  }

  // 마지막 서명과 같은 트랜잭션에서 만든다. 실패하면 서명도 완료되지 않는다.
  async create(tx: Tx, id: string) {
    const tenant = await tenantOf(tx, id);
    const result = await tx.execute(sql`select * from app_econtract_document_source(${id}::uuid)`);
    const source = result.rows[0] as
      | {
          revision: number;
          content: Envelope;
          completed_on: string;
          company_signature: Envelope | null;
          company_at: string | null;
          employee_signature: Envelope;
          employee_at: string;
        }
      | undefined;
    if (!source) throw unavailable();
    const keys = this.keys();
    const { revision } = source;
    const stored = unseal<Snapshot>(source.content, { tenant, document: id, revision }, keys);
    const snapshot = readSnapshot(stored);
    const hash = hashOf(id, revision, stored);
    const signed = (party: Party, sealed: Envelope, at: string): SignedParty => {
      const record = unseal<SignatureRecord>(
        sealed,
        signatureAddress(tenant, id, party, revision),
        keys,
      );
      // 서명한 내용과 저장된 내용이 다르면 문서를 만들지 않는다.
      if (record.hash !== hash) throw broken();
      return {
        party,
        at,
        name: record.name,
        title: party === "company" ? snapshot.values["회사 서명자 직함"] : undefined,
        signature: record.signature,
        browser: record.browser,
        ip: record.ip,
        secondFactor: record.checks.secondFactor,
        link: record.checks.link,
        batch: Boolean(record.batch),
        consentChoice: record.consentChoice,
      };
    };
    const code = Array.from(randomBytes(8), (byte) => ALPHABET[byte % 32]).join("");
    const number = `EC-${source.completed_on}-${code}`;
    const signatures: SignedParty[] = [
      ...(source.company_signature && source.company_at
        ? [signed("company", source.company_signature, source.company_at)]
        : []),
      signed("employee", source.employee_signature, source.employee_at),
    ];
    const pdf = await contractPdf({
      snapshot,
      images: await this.images(tx, tenant, id, snapshot),
      number,
      hash,
      signatures,
    });
    const sealed = JSON.stringify(sealBytes(pdf, fileAddress(tenant, id), keys));
    await tx.transaction(async (sp) => {
      const saved = await sp.execute(
        sql`select app_econtract_store_document(${id}::uuid, ${number}, ${sha256(pdf)}, ${sealed}::jsonb) as ok`,
      );
      // 다른 요청이 먼저 만들었으면 그 문서를 쓴다.
      if (!(saved.rows[0] as { ok: boolean }).ok) return;
      await recordAudit(sp, {
        action: "econtract.document.create",
        targetType: "econtract",
        targetId: id,
        detail: { revision },
      });
    });
  }

  private async images(tx: Tx, tenant: string, id: string, snapshot: Snapshot) {
    const images: Buffer[] = [];
    for (const page of snapshot.upload?.pages.keys() ?? [])
      images.push(await loadPage(tx, this.keys(), tenant, id, snapshot.upload, page + 1));
    return images;
  }

  // 보관한 원본. 해시가 기록과 다르면 내주지 않는다. 앞 단계에서 완료한 계약은 처음 열 때 만든다(U7).
  async original(tx: Tx, id: string) {
    const tenant = await tenantOf(tx, id);
    const read = async () => {
      const result = await tx.execute(
        sql`select number, pdf_hash as hash, sealed from app_econtract_document_file(${id}::uuid)`,
      );
      return result.rows[0] as { number: string; hash: string; sealed: Envelope } | undefined;
    };
    let file = await read();
    if (!file) {
      await this.create(tx, id);
      file = await read();
    }
    if (!file) throw unavailable();
    const pdf = unsealBytes(file.sealed, fileAddress(tenant, id), this.keys());
    if (sha256(pdf) !== file.hash) throw broken();
    return { number: file.number, pdf };
  }

  // 받은 사람 표시가 들어간 사본을 만든다. 시간이 걸리므로 DB 잠금 밖에서 부른다.
  copy(original: Uint8Array, viewer: { email: string; at: string; mailed?: boolean }) {
    const how = viewer.mailed ? "메일로 받은 사람" : "내려받은 사람";
    return stampCopy(original, `${how} ${viewer.email} · ${viewer.at} (회사 시간)`);
  }

  // 사본을 내주기 직전에 권한을 다시 확인하고 해시와 함께 남긴다.
  async record(tx: Tx, id: string, copy: Uint8Array, reason: unknown) {
    const tenant = await tenantOf(tx, id);
    const info = await this.info(tx, id);
    if (!info) throw unavailable();
    const download = randomUUID();
    const sealed = info.reasonRequired
      ? JSON.stringify(
          sealBytes(
            Buffer.from(JSON.stringify({ reason: parseReason(reason) })),
            closureAddress(tenant, `download:${download}`, 1),
            this.keys(),
          ),
        )
      : null;
    await tx.transaction(async (sp) => {
      const saved = await sp.execute(
        sql`select app_econtract_log_download(${download}::uuid, ${id}::uuid, ${sha256(copy)}, ${sealed}::jsonb) as ok`,
      );
      if (!(saved.rows[0] as { ok: boolean }).ok) throw unavailable();
      await recordAudit(sp, {
        action: "econtract.document.download",
        targetType: "econtract",
        targetId: id,
        detail: { role: info.role, onBehalf: info.reasonRequired },
      });
    });
  }

  // 브라우저에서 계산한 해시만 받는다. 파일은 받지 않는다(U5).
  async verify(tx: Tx, hash: string) {
    await requireSubscribed(tx, "econtract");
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))
      throw new ContractError("INPUT", "PDF 파일을 다시 고르세요.");
    const result = await tx.execute(
      sql`select document_id as id, number, role, copied_at as "copiedAt", copied_by as "copiedBy", mailed
        from app_econtract_verify(${hash})`,
    );
    return (
      (result.rows[0] as
        | {
            id: string;
            number: string;
            role: DocumentInfo["role"];
            copiedAt: string | null;
            copiedBy: string | null;
            mailed: boolean;
          }
        | undefined) ?? null
    );
  }

  // HR이 보는 내려받기와 메일 기록. 최근 50건
  async history(tx: Tx, id: string) {
    const tenant = await tenantOf(tx, id);
    const result = await tx.execute(
      sql`select id, email, downloaded_at as at, sealed from app_econtract_download_history(${id}::uuid)`,
    );
    const downloads = result.rows as {
      id: string;
      email: string;
      at: string | Date;
      sealed: Envelope | null;
    }[];
    const deliveries = await tx
      .select()
      .from(contractDeliveries)
      .where(eq(contractDeliveries.documentId, id))
      .orderBy(desc(contractDeliveries.attemptedAt))
      .limit(50);
    return {
      downloads: downloads.map((row) => ({
        id: row.id,
        email: row.email,
        at: new Date(row.at),
        reason: row.sealed
          ? unseal<{ reason: string }>(
              row.sealed,
              closureAddress(tenant, `download:${row.id}`, 1),
              this.keys(),
            ).reason
          : null,
      })),
      deliveries: deliveries.map(
        ({ id, revision, kind, party, channel, status, fallbackSms, attachment, attemptedAt }) => ({
          id,
          revision,
          kind,
          party,
          channel,
          status,
          fallbackSms,
          attachment,
          at: attemptedAt,
        }),
      ),
    };
  }
}
