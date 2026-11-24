import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { type RecordKeys, recordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { isCalendarDate } from "@/lib/input";
import {
  asSystem,
  currentActor,
  recordAudit,
  recordView,
  requirePermission,
  todayOf,
} from "@/modules/auth";
import { dataStartDate, employeeAsOf } from "@/modules/core-hr";
import { requireSubscribed } from "@/modules/subscription";
import { UUID } from "../fields";
import { type CertificateAddress, decryptCertificate, encryptCertificate } from "./crypto";
import {
  CertificateError,
  type CertificateSnapshot,
  certificateInput,
  certText,
  type IssuerProfile,
} from "./fields";
import { certificatePdf } from "./pdf";
import { certificateIssuer, certificateIssuerVersions, certificates } from "./schema";
import { normalizeStamp } from "./stamp";

export const certificateHash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const missing = () =>
  new CertificateError("NOT_FOUND", "정보를 찾을 수 없거나 사용할 권한이 없습니다.");
const stale = () =>
  new CertificateError("CONFLICT", "원본 또는 설정이 바뀌었습니다. 다시 미리보기한 뒤 발급하세요.");
type Scope = { tenant: string; user: string; hr: boolean; own: boolean; date: string };
type Document = {
  snapshot: CertificateSnapshot;
  pdf: string;
  token: string;
  inputHash: string;
  reason: string;
};
const at = (
  tenant: string,
  subject: string,
  id: string | number,
  purpose: CertificateAddress["purpose"],
): CertificateAddress => ({ tenant, subject, id: String(id), purpose });
async function context(tx: Tx) {
  await requireSubscribed(tx, "hris");
  const result = await tx.execute(
    sql`select app_tenant_id() as tenant,app_user_id() as "user",app_record_actor() as ok`,
  );
  const row = result.rows[0] as { tenant: string; user: string; ok: boolean };
  if (!row.ok || !row.user) throw missing();
  return row;
}
async function target(tx: Tx, employee: string, hrOnly = false): Promise<Scope> {
  const c = await context(tx);
  if (!UUID.test(employee)) throw missing();
  const r = await tx.execute(
    sql`select app_certificate_hr(${employee}::uuid) as hr,app_record_self(${employee}::uuid) as own,app_certificate_date(${employee}::uuid)::text as date`,
  );
  const row = r.rows[0] as { hr: boolean; own: boolean; date: string | null };
  if (!row.date || !(hrOnly ? row.hr : row.hr || row.own)) throw missing();
  return { ...c, ...row, date: row.date };
}

export class Certificates {
  constructor(
    private readonly keys: () => RecordKeys = recordKeys,
    private readonly render = certificatePdf,
  ) {}

  private async profile(
    tx: Tx,
    tenant: string,
  ): Promise<{ version: number; value: IssuerProfile } | null> {
    const [pointer] = await tx.select().from(certificateIssuer);
    if (!pointer) return null;
    const [row] = await asSystem(tx, () =>
      tx
        .select()
        .from(certificateIssuerVersions)
        .where(eq(certificateIssuerVersions.version, pointer.version)),
    );
    if (!row) throw missing();
    return {
      version: row.version,
      value: decryptCertificate<IssuerProfile>(
        row.sealed,
        at(tenant, tenant, row.version, "issuer"),
        this.keys(),
      ),
    };
  }

  async settings(tx: Tx) {
    const c = await context(tx);
    await requirePermission(tx, "hr.all", { action: "certificate.settings_view" });
    const current = await this.profile(tx, c.tenant);
    if (!current)
      return {
        version: 0,
        name: "",
        representative: "",
        address: "",
        enabled: false,
        hasStamp: false,
      };
    const { name, representative, address, enabled, stamp } = current.value;
    return { version: current.version, name, representative, address, enabled, hasStamp: !!stamp };
  }

  async configure(
    tx: Tx,
    expected: number,
    input: {
      name: unknown;
      representative: unknown;
      address: unknown;
      enabled: boolean;
      reason: unknown;
    },
    stamp?: Uint8Array,
  ) {
    await lockTimeline(tx);
    const c = await context(tx);
    await requirePermission(tx, "hr.all", { action: "certificate.settings" });
    if (
      !Number.isSafeInteger(expected) ||
      expected < 0 ||
      typeof input.enabled !== "boolean" ||
      Object.keys(input).some(
        (k) => !["name", "representative", "address", "enabled", "reason"].includes(k),
      )
    )
      throw new CertificateError("INPUT", "발급기관 설정을 확인하세요.");
    const current = await this.profile(tx, c.tenant);
    if ((current?.version ?? 0) !== expected) throw stale();
    const normalized = stamp
      ? (await normalizeStamp(stamp)).toString("base64")
      : current?.value.stamp;
    if (!normalized) throw new CertificateError("STAMP", "직인을 등록한 뒤 발급기관을 설정하세요.");
    const value: IssuerProfile = {
      name: certText(input.name, 100, true),
      representative: certText(input.representative, 100, true),
      address: certText(input.address, 200),
      enabled: input.enabled,
      stamp: normalized,
      reason: certText(input.reason, 2000, true),
    };
    const version = expected + 1;
    const sealed = encryptCertificate(
      value,
      at(c.tenant, c.tenant, version, "issuer"),
      this.keys(),
    );
    await tx.transaction(async (sp) => {
      await sp.insert(certificateIssuerVersions).values({ version, changedBy: c.user, sealed });
      await sp
        .insert(certificateIssuer)
        .values({ version })
        .onConflictDoUpdate({ target: certificateIssuer.tenantId, set: { version } });
      await recordAudit(sp, { action: "certificate.settings", detail: { version } });
    });
    return version;
  }

  private async source(tx: Tx, employee: string, raw: unknown) {
    employee = employee.toLowerCase();
    const input = certificateInput(raw);
    const scope = await target(tx, employee);
    const profile = await this.profile(tx, scope.tenant);
    if (!profile?.value.enabled)
      throw new CertificateError("ISSUER", "발급기관과 직인 설정을 먼저 확인하세요.");
    const today = await todayOf(tx);
    if (input.kind === "employment" && scope.date !== today)
      throw new CertificateError("RETIRED", "퇴사자는 경력 증명서를 HR 대행으로 발급하세요.");
    const person = await asSystem(tx, () => employeeAsOf(tx, employee, scope.date));
    const start = await asSystem(tx, () => dataStartDate(tx));
    if (
      !person ||
      person.hireDate > scope.date ||
      (start && person.hireDate < start) ||
      person.status === "terminated"
    )
      throw new CertificateError(
        "HISTORY",
        "입사일 또는 필요한 확정 이력이 부족합니다. 원본을 먼저 확인하세요.",
      );
    const snapshot: CertificateSnapshot = {
      kind: input.kind,
      name: person.name,
      from: person.hireDate,
      to: scope.date,
      employed: scope.date === today,
      issuer: { name: profile.value.name, representative: profile.value.representative },
      issuedOn: today,
    };
    for (const field of input.fields) {
      if (field === "address") {
        if (profile.value.address) snapshot.issuer.address = profile.value.address;
        continue;
      }
      const value = person[field]?.name;
      if (!value)
        throw new CertificateError(
          "HISTORY",
          "선택 항목의 확정 이력이 없습니다. 항목을 해제하거나 원본을 확인하세요.",
        );
      snapshot[field] = value;
    }
    if (input.purpose) snapshot.purpose = input.purpose;
    if (input.recipient) snapshot.recipient = input.recipient;
    // 값이 우연히 같아도 인사 정정·발령 원본이 교체되면 재확인한다.
    const facts = await asSystem(tx, () =>
      tx.execute(
        sql`select id,dimension,text_value,org_id,code_id,effective_from,effective_to,ended from emp_facts where employee_id=${employee} and active order by id`,
      ),
    );
    const expected = certificateHash(
      JSON.stringify([employee.toLowerCase(), profile.version, snapshot, facts.rows]),
    );
    return { scope, profile, input, snapshot, expected };
  }

  async preview(tx: Tx, employee: string, input: unknown) {
    await lockTimeline(tx);
    const source = await this.source(tx, employee, input);
    const pdf = await this.render(
      source.snapshot,
      Buffer.from(source.profile.value.stamp, "base64"),
      "",
      "",
      true,
    );
    await recordView(tx, {
      action: "certificate.preview",
      targetType: "employee",
      targetId: employee.toLowerCase(),
    });
    return { expected: source.expected, snapshot: source.snapshot, pdf };
  }

  async issue(
    tx: Tx,
    employee: string,
    raw: unknown,
    expected: string,
    requestKey: string,
    delegation: { confirmed: boolean; reason: unknown },
  ) {
    await lockTimeline(tx);
    const scope = await target(tx, employee);
    if (!UUID.test(requestKey) || !/^[0-9a-f]{64}$/.test(expected))
      throw new CertificateError("INPUT", "미리보기와 발급 요청을 다시 확인하세요.");
    const input = certificateInput(raw);
    const reason = certText(delegation.reason ?? "", 2000, !scope.own);
    if (!scope.own && (!scope.hr || delegation.confirmed !== true))
      throw new CertificateError(
        "DELEGATION",
        "본인 요청과 전달 대상을 확인한 뒤 대행 발급하세요.",
      );
    const inputHash = certificateHash(
      JSON.stringify([employee.toLowerCase(), input, reason, !scope.own && delegation.confirmed]),
    );
    const [existing] = await tx
      .select()
      .from(certificates)
      .where(and(eq(certificates.issuedBy, scope.user), eq(certificates.requestKey, requestKey)));
    if (existing) {
      const old = decryptCertificate<Document>(
        existing.sealed,
        at(scope.tenant, existing.employeeId, existing.id, "document"),
        this.keys(),
      );
      if (old.inputHash !== inputHash)
        throw new CertificateError(
          "DUPLICATE",
          "이미 사용한 발급 요청입니다. 새 미리보기로 발급하세요.",
        );
      return existing.id;
    }
    const source = await this.source(tx, employee, input);
    if (source.expected !== expected) throw stale();
    const id = crypto.randomUUID();
    const token = randomBytes(24).toString("base64url");
    const pdf = await this.render(
      source.snapshot,
      Buffer.from(source.profile.value.stamp, "base64"),
      id,
      token,
    );
    const payload: Document = {
      snapshot: source.snapshot,
      pdf: pdf.toString("base64"),
      token,
      inputHash,
      reason,
    };
    const sealed = encryptCertificate(
      payload,
      at(scope.tenant, employee, id, "document"),
      this.keys(),
    );
    await tx.transaction(async (sp) => {
      await sp.insert(certificates).values({
        id,
        employeeId: employee.toLowerCase(),
        kind: input.kind,
        issuedOn: source.snapshot.issuedOn,
        issuerVersion: source.profile.version,
        publicIssuer: source.snapshot.issuer.name,
        verificationHash: certificateHash(token),
        pdfHash: certificateHash(pdf),
        sealed,
        requestKey,
        issuedBy: scope.user,
      });
      await recordAudit(sp, {
        action: "certificate.issue",
        targetType: "certificate",
        targetId: id,
        detail: {
          employeeId: employee.toLowerCase(),
          kind: input.kind,
          issuerVersion: source.profile.version,
        },
      });
    });
    return id;
  }

  private async row(tx: Tx, id: string, hrOnly = false) {
    await context(tx);
    if (!UUID.test(id)) throw missing();
    const [row] = await tx.select().from(certificates).where(eq(certificates.id, id));
    if (!row) throw missing();
    const scope = await target(tx, row.employeeId, hrOnly);
    return { row, scope };
  }

  async download(tx: Tx, id: string) {
    await lockTimeline(tx);
    const { row, scope } = await this.row(tx, id);
    if (row.status !== "issued")
      throw new CertificateError("REVOKED", "취소된 증명서는 다시 받을 수 없습니다.");
    const value = decryptCertificate<Document>(
      row.sealed,
      at(scope.tenant, row.employeeId, row.id, "document"),
      this.keys(),
    );
    const pdf = Buffer.from(value.pdf, "base64");
    if (certificateHash(pdf) !== row.pdfHash)
      throw new CertificateError("INTEGRITY", "발급 원본을 확인할 수 없습니다.");
    await recordAudit(tx, {
      action: "certificate.download",
      targetType: "certificate",
      targetId: row.id,
    });
    return { pdf, kind: row.kind, id: row.id };
  }

  async detail(tx: Tx, id: string) {
    const { row, scope } = await this.row(tx, id);
    const value = decryptCertificate<Document>(
      row.sealed,
      at(scope.tenant, row.employeeId, row.id, "document"),
      this.keys(),
    );
    const reason =
      scope.hr && row.revocation
        ? decryptCertificate<{ reason: string }>(
            row.revocation,
            at(scope.tenant, row.employeeId, row.id, "revocation"),
            this.keys(),
          ).reason
        : null;
    await recordView(tx, {
      action: "certificate.view",
      targetType: "employee",
      targetId: row.employeeId,
      detail: { documentId: row.id },
    });
    const snapshot = { ...value.snapshot };
    if (!scope.hr) {
      delete snapshot.purpose;
      delete snapshot.recipient;
    }
    return {
      id: row.id,
      employeeId: row.employeeId,
      kind: row.kind,
      issuedOn: row.issuedOn,
      status: row.status,
      snapshot,
      delegationReason: scope.hr ? value.reason : null,
      revocationReason: reason,
      canRevoke: scope.hr && row.status === "issued",
    };
  }

  async revoke(tx: Tx, id: string, reason: unknown) {
    await lockTimeline(tx);
    const { row, scope } = await this.row(tx, id, true);
    if (row.status !== "issued") throw new CertificateError("FINAL", "이미 취소된 증명서입니다.");
    const sealed = encryptCertificate(
      { reason: certText(reason, 2000, true) },
      at(scope.tenant, row.employeeId, row.id, "revocation"),
      this.keys(),
    );
    await tx.transaction(async (sp) => {
      await recordAudit(sp, {
        action: "certificate.revoke",
        targetType: "certificate",
        targetId: row.id,
      });
      await sp
        .update(certificates)
        .set({
          status: "revoked",
          revokedBy: scope.user,
          revokedAt: new Date(),
          revocation: sealed,
        })
        .where(eq(certificates.id, row.id));
    });
  }

  async list(
    tx: Tx,
    search: {
      page?: number;
      employee?: string;
      kind?: string;
      status?: string;
      from?: string;
      to?: string;
    } = {},
  ) {
    await context(tx);
    const page = search.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000)
      throw new CertificateError("INPUT", "페이지를 확인하세요.");
    const conditions = [];
    if (search.from) {
      if (!isCalendarDate(search.from))
        throw new CertificateError("INPUT", "실제 달력 날짜를 입력하세요.");
      conditions.push(sql`${certificates.issuedOn}>=${search.from}`);
    }
    if (search.to) {
      if (!isCalendarDate(search.to))
        throw new CertificateError("INPUT", "실제 달력 날짜를 입력하세요.");
      conditions.push(sql`${certificates.issuedOn}<=${search.to}`);
    }
    if (search.from && search.to && search.from > search.to)
      throw new CertificateError("INPUT", "검색 기간을 확인하세요.");
    if (search.employee) {
      if (!UUID.test(search.employee)) throw missing();
      conditions.push(eq(certificates.employeeId, search.employee));
    }
    if (search.kind) {
      if (!["employment", "career"].includes(search.kind))
        throw new CertificateError("INPUT", "종류를 확인하세요.");
      conditions.push(eq(certificates.kind, search.kind as "employment" | "career"));
    }
    if (search.status) {
      if (!["issued", "revoked"].includes(search.status))
        throw new CertificateError("INPUT", "상태를 확인하세요.");
      conditions.push(eq(certificates.status, search.status as "issued" | "revoked"));
    }
    const rows = await tx
      .select({
        id: certificates.id,
        employeeId: certificates.employeeId,
        kind: certificates.kind,
        status: certificates.status,
        issuedBy: certificates.issuedBy,
        issuedAt: certificates.issuedAt,
      })
      .from(certificates)
      .where(and(...conditions))
      .orderBy(desc(certificates.issuedAt), desc(certificates.id))
      .limit(51)
      .offset((page - 1) * 50);
    await recordAudit(tx, { action: "certificate.list", detail: { page } });
    const named = [];
    for (const row of rows.slice(0, 50)) {
      const result = await asSystem(tx, () =>
        tx.execute(
          sql`select e.name as "employeeName", a.name as "issuerName" from employees e join users u on u.id=${row.issuedBy} and u.tenant_id=e.tenant_id left join employees a on a.id=u.employee_id and a.tenant_id=u.tenant_id where e.id=${row.employeeId}`,
        ),
      );
      const names = result.rows[0] as
        | { employeeName: string; issuerName: string | null }
        | undefined;
      named.push({
        ...row,
        employeeName: names?.employeeName ?? "사원",
        issuerName: names?.issuerName ?? "발급 담당자",
      });
    }
    return { rows: named, page, more: rows.length > 50 };
  }

  async targets(tx: Tx, query = "", page = 1) {
    await context(tx);
    await requirePermission(tx, "hr", { action: "certificate.targets" });
    const q = certText(query, 100);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000)
      throw new CertificateError("INPUT", "페이지를 확인하세요.");
    const result = await tx.execute(
      sql`select id,name,emp_no as "empNo" from app_certificate_targets(${q},51,${(page - 1) * 50})`,
    );
    await recordAudit(tx, { action: "certificate.targets", detail: { page } });
    return {
      rows: (result.rows as { id: string; name: string; empNo: string }[]).slice(0, 50),
      more: result.rows.length > 50,
      page,
    };
  }

  async rotate(tx: Tx, limit = 100) {
    if ((await currentActor(tx))?.kind !== "system") throw missing();
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw new CertificateError("INPUT", "처리 크기를 확인하세요.");
    await lockTimeline(tx);
    const c = await tx.execute(sql`select app_tenant_id() as tenant`);
    const tenant = String(c.rows[0].tenant);
    const keys = this.keys();
    return tx.transaction(async (sp) => {
      const issuers = await sp
        .select()
        .from(certificateIssuerVersions)
        .where(sql`${certificateIssuerVersions.sealed}->>'keyVersion'<>${keys.active}`)
        .limit(limit);
      for (const r of issuers) {
        const address = at(tenant, tenant, r.version, "issuer");
        const sealed = encryptCertificate(
          decryptCertificate(r.sealed, address, keys),
          address,
          keys,
        );
        decryptCertificate(sealed, address, keys);
        await sp
          .update(certificateIssuerVersions)
          .set({ sealed })
          .where(eq(certificateIssuerVersions.version, r.version));
      }
      const docs = await sp
        .select()
        .from(certificates)
        .where(
          sql`${certificates.sealed}->>'keyVersion'<>${keys.active} or ${certificates.revocation}->>'keyVersion'<>${keys.active}`,
        )
        .limit(limit);
      for (const r of docs) {
        const address = at(tenant, r.employeeId, r.id, "document");
        const value = decryptCertificate<Document>(r.sealed, address, keys);
        if (certificateHash(Buffer.from(value.pdf, "base64")) !== r.pdfHash)
          throw new CertificateError("INTEGRITY", "발급 원본을 확인할 수 없습니다.");
        const sealed = encryptCertificate(value, address, keys);
        const revAt = at(tenant, r.employeeId, r.id, "revocation");
        const revocation = r.revocation
          ? encryptCertificate(decryptCertificate(r.revocation, revAt, keys), revAt, keys)
          : null;
        await sp.update(certificates).set({ sealed, revocation }).where(eq(certificates.id, r.id));
      }
      if (issuers.length || docs.length)
        await recordAudit(sp, {
          action: "certificate.keys_rotate",
          detail: { keyVersion: keys.active, issuers: issuers.length, documents: docs.length },
        });
      return { issuers: issuers.length, documents: docs.length };
    });
  }

  async verifyKeys(tx: Tx) {
    if ((await currentActor(tx))?.kind !== "system") throw missing();
    await lockTimeline(tx);
    const r = await tx.execute(sql`select app_tenant_id() as tenant`);
    const tenant = String(r.rows[0].tenant);
    const keys = this.keys();
    let count = 0;
    const issuers = await tx.select().from(certificateIssuerVersions);
    for (const issuer of issuers) {
      decryptCertificate(issuer.sealed, at(tenant, tenant, issuer.version, "issuer"), keys);
      if (issuer.sealed.keyVersion !== keys.active)
        throw new CertificateError("OLD_KEY", "이전 키 암호문이 남아 있습니다.");
      count++;
    }
    const docs = await tx.select().from(certificates);
    for (const row of docs) {
      const doc = decryptCertificate<Document>(
        row.sealed,
        at(tenant, row.employeeId, row.id, "document"),
        keys,
      );
      if (
        row.sealed.keyVersion !== keys.active ||
        certificateHash(Buffer.from(doc.pdf, "base64")) !== row.pdfHash
      )
        throw new CertificateError("INTEGRITY", "키 또는 발급 원본을 확인하세요.");
      count++;
      if (row.revocation) {
        decryptCertificate(row.revocation, at(tenant, row.employeeId, row.id, "revocation"), keys);
        if (row.revocation.keyVersion !== keys.active)
          throw new CertificateError("OLD_KEY", "이전 키 암호문이 남아 있습니다.");
        count++;
      }
    }
    return count;
  }
}
export const certificateService = new Certificates();
