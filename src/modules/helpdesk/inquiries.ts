import { and, asc, desc, eq, gt, lte, sql } from "drizzle-orm";
import { helpdeskKeys, helpdeskModelConfig, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { currentActor, recordAudit, requirePermission } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import { decryptInquiry, encryptInquiry } from "./crypto";
import { HelpdeskError, idOf, plainText, revisionOf } from "./fields";
import { helpdeskInquiries } from "./inquiry-schema";

type Row = typeof helpdeskInquiries.$inferSelect;
const unavailable = () =>
  new HelpdeskError("NOT_FOUND", "문의를 찾을 수 없거나 열람할 수 없습니다.");
const conflict = () => new HelpdeskError("CONFLICT", "문의가 변경되었습니다. 새로 조회하세요.");
const address = (r: Row) => ({ tenant: r.tenantId, document: r.id, version: String(r.revision) });
const metadata = (r: Row) => ({
  id: r.id,
  status: r.status,
  revision: r.revision,
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(),
});

export class Inquiries {
  constructor(
    private readonly keys: () => RecordKeys = helpdeskKeys,
    private readonly config = helpdeskModelConfig,
  ) {}
  private enabled() {
    if (this.config().mode !== "mock")
      throw new HelpdeskError(
        "STATE",
        "시험용 문의 접수가 비활성화되어 있습니다. 실제 고객 데이터는 입력하지 마세요.",
      );
  }
  private async context(tx: Tx, system = false) {
    await lockTimeline(tx);
    const actor = await currentActor(tx);
    if (system ? actor?.kind !== "system" : actor?.kind !== "user") throw unavailable();
    if (!system) await requireSubscribed(tx, "hr_ops");
    const result = await tx.execute(
      sql`select app_tenant_id() as tenant, app_helpdesk_actor() as ok`,
    );
    const c = result.rows[0] as { tenant: string; ok: boolean };
    if (!c.ok || !c.tenant) throw unavailable();
    return { tenant: c.tenant, user: actor?.kind === "user" ? actor.userId : null };
  }
  private decode(r: Row) {
    if (!r.sealed) throw unavailable();
    const value = decryptInquiry(r.sealed, address(r), this.keys()) as {
      question?: unknown;
      answer?: unknown;
    };
    if (!value || typeof value !== "object") throw unavailable();
    return {
      question: plainText(value.question, 2000, true),
      answer: value.answer === null ? null : plainText(value.answer, 2000, true),
    };
  }
  async create(tx: Tx, input: { id: string; question: string; confirmed: boolean }) {
    this.enabled();
    const c = await this.context(tx);
    if (input?.confirmed !== true)
      throw new HelpdeskError(
        "INPUT",
        "전달 내용과 전사 HR 수신 범위를 확인해야 접수할 수 있습니다.",
      );
    const id = idOf(input.id);
    const question = plainText(input.question, 2000, true);
    const [existing] = await tx
      .select()
      .from(helpdeskInquiries)
      .where(and(eq(helpdeskInquiries.id, id), eq(helpdeskInquiries.tenantId, c.tenant)));
    if (existing) {
      if (existing.createdBy !== c.user || this.decode(existing).question !== question)
        throw conflict();
      return metadata(existing);
    }
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + 30 * 86400_000);
    await recordAudit(tx, {
      action: "helpdesk.inquiry.create",
      targetType: "helpdesk_inquiry",
      targetId: id,
      detail: { state: "open", revision: 1 },
    });
    const [row] = await tx
      .insert(helpdeskInquiries)
      .values({
        id,
        tenantId: c.tenant,
        createdBy: c.user as string,
        createdAt,
        expiresAt,
        sealed: encryptInquiry(
          { question, answer: null },
          { tenant: c.tenant, document: id, version: "1" },
          this.keys(),
        ),
      })
      .returning();
    return metadata(row);
  }
  async list(tx: Tx, page = 1, inbox = false) {
    const c = await this.context(tx);
    if (inbox) await requirePermission(tx, "hr.all", { action: "helpdesk.inquiry.list" });
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      throw new HelpdeskError("INPUT", "목록 페이지를 확인하세요.");
    const rows = await tx
      .select()
      .from(helpdeskInquiries)
      .where(
        and(
          eq(helpdeskInquiries.tenantId, c.tenant),
          gt(helpdeskInquiries.expiresAt, new Date()),
          ...(!inbox ? [eq(helpdeskInquiries.createdBy, c.user as string)] : []),
        ),
      )
      .orderBy(desc(helpdeskInquiries.createdAt), asc(helpdeskInquiries.id))
      .limit(21)
      .offset((page - 1) * 20);
    await recordAudit(tx, {
      action: "helpdesk.inquiry.list",
      targetType: "helpdesk_inquiry",
      detail: { page, inbox },
    });
    return { page, hasMore: rows.length > 20, items: rows.slice(0, 20).map(metadata) };
  }
  async read(tx: Tx, id: string) {
    const c = await this.context(tx);
    const [r] = await tx
      .select()
      .from(helpdeskInquiries)
      .where(
        and(
          eq(helpdeskInquiries.tenantId, c.tenant),
          eq(helpdeskInquiries.id, idOf(id)),
          gt(helpdeskInquiries.expiresAt, new Date()),
        ),
      );
    if (!r) throw unavailable();
    const content = this.decode(r);
    await recordAudit(tx, {
      action: "helpdesk.inquiry.view",
      targetType: "helpdesk_inquiry",
      targetId: r.id,
    });
    return { ...metadata(r), ...content };
  }
  async resolve(tx: Tx, input: { id: string; expectedRevision: number; answer: string }) {
    this.enabled();
    const c = await this.context(tx);
    await requirePermission(tx, "hr.all", { action: "helpdesk.inquiry.resolve" });
    const revision = revisionOf(input.expectedRevision);
    const answer = plainText(input.answer, 2000, true);
    const [r] = await tx
      .select()
      .from(helpdeskInquiries)
      .where(
        and(
          eq(helpdeskInquiries.tenantId, c.tenant),
          eq(helpdeskInquiries.id, idOf(input.id)),
          gt(helpdeskInquiries.expiresAt, new Date()),
        ),
      )
      .for("update");
    if (!r) throw unavailable();
    if (r.status !== "open" || r.revision !== revision) throw conflict();
    const content = this.decode(r);
    await recordAudit(tx, {
      action: "helpdesk.inquiry.resolve",
      targetType: "helpdesk_inquiry",
      targetId: r.id,
      detail: { state: "resolved", revision: revision + 1 },
    });
    const [updated] = await tx
      .update(helpdeskInquiries)
      .set({
        status: "resolved",
        revision: revision + 1,
        respondedBy: c.user,
        respondedAt: new Date(),
        sealed: encryptInquiry(
          { ...content, answer },
          address({ ...r, revision: revision + 1 }),
          this.keys(),
        ),
      })
      .where(eq(helpdeskInquiries.id, r.id))
      .returning();
    return metadata(updated);
  }
  async expire(tx: Tx) {
    this.enabled();
    const c = await this.context(tx, true);
    const rows = await tx
      .select()
      .from(helpdeskInquiries)
      .where(
        and(
          eq(helpdeskInquiries.tenantId, c.tenant),
          lte(helpdeskInquiries.expiresAt, new Date()),
          sql`${helpdeskInquiries.status}<>'expired'`,
        ),
      )
      .orderBy(asc(helpdeskInquiries.id))
      .limit(20);
    for (const r of rows) {
      await recordAudit(tx, {
        action: "helpdesk.inquiry.expire",
        targetType: "helpdesk_inquiry",
        targetId: r.id,
        detail: { state: "expired", revision: r.revision + 1 },
      });
      await tx
        .update(helpdeskInquiries)
        .set({ status: "expired", sealed: null, revision: r.revision + 1 })
        .where(eq(helpdeskInquiries.id, r.id));
    }
    return { count: rows.length };
  }
  async rotate(tx: Tx) {
    const c = await this.context(tx, true);
    const keys = this.keys();
    const rows = await tx
      .select()
      .from(helpdeskInquiries)
      .where(
        and(
          eq(helpdeskInquiries.tenantId, c.tenant),
          gt(helpdeskInquiries.expiresAt, new Date()),
          sql`${helpdeskInquiries.sealed}->>'keyVersion'<>${keys.active}`,
        ),
      )
      .orderBy(asc(helpdeskInquiries.id))
      .limit(20);
    for (const r of rows)
      await tx
        .update(helpdeskInquiries)
        .set({ sealed: encryptInquiry(this.decode(r), address(r), keys) })
        .where(eq(helpdeskInquiries.id, r.id));
    if (rows.length)
      await recordAudit(tx, {
        action: "helpdesk.inquiry.keys.rotate",
        detail: { count: rows.length, keyVersion: keys.active },
      });
    return { count: rows.length };
  }
  async verifyKeys(tx: Tx) {
    const c = await this.context(tx, true);
    const remaining = await tx
      .select({ id: helpdeskInquiries.id })
      .from(helpdeskInquiries)
      .where(
        and(
          eq(helpdeskInquiries.tenantId, c.tenant),
          lte(helpdeskInquiries.expiresAt, new Date()),
          sql`${helpdeskInquiries.sealed} is not null`,
        ),
      )
      .limit(1);
    if (remaining.length)
      throw new HelpdeskError(
        "CRYPTO",
        "만료 문의 원문을 먼저 정리하세요. 백업의 옛 키는 별도 복구 검증 전까지 보존하세요.",
      );
    let cursor: string | null = null;
    let count = 0;
    for (;;) {
      const rows: Row[] = await tx
        .select()
        .from(helpdeskInquiries)
        .where(
          and(
            eq(helpdeskInquiries.tenantId, c.tenant),
            gt(helpdeskInquiries.expiresAt, new Date()),
            ...(cursor ? [gt(helpdeskInquiries.id, cursor)] : []),
          ),
        )
        .orderBy(asc(helpdeskInquiries.id))
        .limit(20);
      for (const r of rows) {
        this.decode(r);
        if (r.sealed?.keyVersion !== this.keys().active)
          throw new HelpdeskError("CRYPTO", "활성 키로 교체되지 않은 문의가 있습니다.");
        count++;
      }
      if (rows.length < 20) break;
      cursor = rows.at(-1)?.id ?? null;
    }
    await recordAudit(tx, {
      action: "helpdesk.inquiry.keys.verify",
      detail: { count, keyVersion: this.keys().active },
    });
    return { count };
  }
}
export const inquiries = new Inquiries();
