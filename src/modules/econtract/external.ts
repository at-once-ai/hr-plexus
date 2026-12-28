import { sql } from "drizzle-orm";
import { econtractKeys, type RecordKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { hashToken, newSessionToken, recordAudit, withContext } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import type { EmailSender } from "@/modules/email/sender";
import { type Envelope, unseal } from "./crypto";
import { ContractDocuments } from "./documents";
import { pageView } from "./drafts";
import { IDENTITY_TRIES, LINK_MINUTES, sameIdentity } from "./external-party";
import type { KakaoSender } from "./kakao";
import { notifyContract } from "./mail";
import { type Client, ContractSigning, identityAvailable } from "./signing";
import type { Snapshot } from "./snapshot";
import { ContractError } from "./terms";
import { companyTime } from "./views";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
// 링크가 틀렸는지 끝났는지 구분해 알려 주지 않는다.
const ended = () =>
  new ContractError(
    "NOT_FOUND",
    "링크가 만료됐거나 새 링크로 바뀌었습니다. 가장 최근에 받은 메일이나 카카오톡(문자)의 링크를 여세요. 그래도 안 되면 계약을 보낸 회사에 문의하세요.",
  );
const locked = () =>
  new ContractError(
    "CONFLICT",
    `본인 확인을 ${IDENTITY_TRIES}번 틀려 링크를 잠갔습니다. 계약을 보낸 회사에 새 링크를 요청하세요.`,
  );
const expired = () =>
  new ContractError(
    "NOT_FOUND",
    "본인 확인 시간이 끝났습니다. 메일이나 카카오톡(문자)의 링크를 다시 여세요.",
  );
const otherContract = () =>
  new ContractError(
    "CONFLICT",
    "다른 창에서 다른 계약을 열어 이 화면의 확인이 끝났습니다. 이 계약의 메일이나 카카오톡(문자) 링크를 다시 여세요.",
  );
const mismatch = (left: number) =>
  left > 0
    ? new ContractError(
        "INPUT",
        `이름이나 휴대폰 번호가 회사에 등록된 것과 다릅니다. ${left}번 더 틀리면 링크가 잠깁니다.`,
      )
    : locked();
type Identity = { name: unknown; phone: unknown };
type Entry = { id: string; revision: number };

// 회사 계정이 없는 상대방의 처리(X3~X5, W4~W7). 로그인 대신 메일 링크와 본인 확인을 쓴다.
// 인증 값 하나로 계약 하나만 볼 수 있고, 볼 수 있는 때는 DB 함수가 다시 확인한다.
export class ContractExternal {
  constructor(
    private readonly db: Db,
    private readonly keys: () => RecordKeys = econtractKeys,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // 링크나 인증 값으로 고객사를 찾아 그 회사의 시스템 문맥에서 실행한다.
  private async inside<T>(
    token: unknown,
    missing: () => ContractError,
    fn: (tx: Tx, hash: string, tenant: string) => Promise<T>,
  ): Promise<T> {
    if (typeof token !== "string" || !TOKEN.test(token)) throw missing();
    const hash = hashToken(token);
    const found = await this.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_user`);
      return tx.execute(sql`select app_econtract_link_tenant(${hash}) as tenant`);
    });
    const { tenant } = found.rows[0] as { tenant: string | null };
    if (!tenant) throw missing();
    return withContext(this.db, tenant, { kind: "system" }, (tx) => fn(tx, hash, tenant), {
      now: this.now(),
    });
  }

  private async link(tx: Tx, hash: string, tenant: string) {
    const result = await tx.execute(
      sql`select document_id as id, revision, company, sealed, locked from app_econtract_open_link(${hash})`,
    );
    const row = result.rows[0] as
      | (Entry & { company: string; sealed: Envelope; locked: boolean })
      | undefined;
    if (!row) throw ended();
    if (row.locked) throw locked();
    const snapshot = unseal<Snapshot>(
      row.sealed,
      { tenant, document: row.id, revision: row.revision },
      this.keys(),
    );
    return { ...row, snapshot };
  }

  // 본인 확인 전에는 회사명과 서식 이름만 보인다(X3).
  open(token: unknown) {
    return this.inside(token, ended, async (tx, hash, tenant) => {
      const { company, snapshot } = await this.link(tx, hash, tenant);
      return { company, template: snapshot.template.name, available: identityAvailable() };
    });
  }

  // 틀린 횟수를 커밋한 뒤 거절하도록 오류를 값으로 돌려받아 던진다.
  private async check(
    tx: Tx,
    { id, revision }: Entry,
    snapshot: Snapshot,
    input: Identity,
    success: { hash: string; until: Date } | null,
  ): Promise<ContractError | null> {
    const ok = Boolean(snapshot.external && sameIdentity(snapshot.external, input));
    let left = IDENTITY_TRIES;
    if (!ok || success) {
      const saved = await tx.execute(
        sql`select app_econtract_link_result(${id}::uuid, ${revision}::integer, ${ok ? success?.hash : null},
          ${ok ? success?.until.toISOString() : null}::timestamptz) as failures`,
      );
      const { failures } = saved.rows[0] as { failures: number | null };
      if (failures === null) return locked();
      left -= failures;
    }
    await recordAudit(tx, {
      action: "econtract.external.verify",
      targetType: "econtract",
      targetId: id,
      detail: { revision, ok },
    });
    return ok ? null : mismatch(left);
  }

  // 개인정보 안내를 확인한 뒤 본인 확인을 한다. 30분 동안 쓰는 인증 값을 돌려준다(W6·W7).
  async verify(token: unknown, input: Identity & { notice: unknown }) {
    if (input.notice !== true) throw new ContractError("INPUT", "개인정보 안내를 확인해 주세요.");
    if (!identityAvailable())
      throw new ContractError("CONFLICT", "휴대폰 본인인증을 쓸 수 없어 계약서를 열 수 없습니다.");
    const session = newSessionToken();
    const refused = await this.inside(token, ended, async (tx, hash, tenant) => {
      const link = await this.link(tx, hash, tenant);
      return this.check(tx, link, link.snapshot, input, {
        hash: hashToken(session),
        until: new Date(this.now().getTime() + LINK_MINUTES * 60_000),
      });
    });
    if (refused) throw refused;
    return session;
  }

  // 인증을 마친 상대방으로 실행한다. 이 안에서는 그 계약 하나만 보인다.
  // 쿠키는 브라우저에 하나뿐이라, 화면(shown)이 보여 준 계약과 다르면 아무것도 하지 않는다.
  private as<T>(
    session: unknown,
    fn: (tx: Tx, entry: Entry) => Promise<T>,
    { write = false, shown }: { write?: boolean; shown?: unknown } = {},
  ) {
    return this.inside(session, expired, async (tx, hash) => {
      if (write) await lockTimeline(tx);
      const found = await tx.execute(
        sql`select document_id as id, revision from app_econtract_enter(${hash}, ${this.now().toISOString()}::timestamptz)`,
      );
      const entry = found.rows[0] as Entry | undefined;
      if (!entry) throw expired();
      if (shown !== undefined && shown !== entry.id) throw otherContract();
      return fn(tx, entry);
    });
  }

  view(session: unknown) {
    return this.as(session, async (tx, { id, revision }) => {
      const contract = await new ContractSigning(this.keys).get(tx, id);
      // 계정이 없어 열람 기록 도우미가 남기지 않으므로 직접 남긴다.
      await recordAudit(tx, {
        action: "econtract.external.view",
        targetType: "econtract",
        targetId: id,
        detail: { revision },
      });
      return {
        ...contract,
        document: await new ContractDocuments(this.keys).info(tx, id),
        at: await companyTime(tx),
        timezone: (await getTenant(tx)).timezone,
      };
    });
  }

  // 올린 계약서의 한 쪽. 다른 계약의 화면이면 주지 않는다.
  page(session: unknown, shown: unknown, page: number) {
    return this.as(
      session,
      async (tx, { id }) => {
        const { image, revision } = await new ContractSigning(this.keys).page(tx, id, page);
        await recordAudit(tx, pageView(id, revision, page));
        return image;
      },
      { shown: String(shown) },
    );
  }

  async sign(
    session: unknown,
    input: {
      id: unknown;
      expectedRevision: number;
      consent: unknown;
      signature: unknown;
    } & Identity,
    client: Client,
    sender?: EmailSender,
    kakaoSender?: KakaoSender,
  ) {
    const result = await this.as(
      session,
      (tx, entry) =>
        new ContractSigning(this.keys).signExternal(tx, { ...input, id: entry.id }, client, (s) =>
          this.check(tx, entry, s, input, null),
        ),
      { write: true, shown: String(input.id) },
    );
    if (result instanceof ContractError) throw result;
    // 완료본 메일과(선택 시) 카카오톡 완료 안내를 보낸다. 지금 화면의 인증은 이어진다.
    const mail = await notifyContract(
      (fn) => this.as(session, (tx) => fn(tx), { shown: result.id }),
      result.id,
      {
        keys: this.keys,
        sender,
        kakaoSender,
      },
    );
    return { completed: result.completed, mail };
  }

  decline(session: unknown, shown: unknown, expectedRevision: number, reason: unknown) {
    return this.as(
      session,
      async (tx, { id }) => {
        await new ContractSigning(this.keys).decline(tx, id, expectedRevision, reason);
      },
      { write: true, shown: String(shown) },
    );
  }

  // 완료 PDF 사본. 사본을 만드는 동안 DB를 잡아 두지 않고, 내주기 직전에 다시 확인한다(X5).
  async download(session: unknown, id: unknown) {
    const shown = String(id);
    const documents = new ContractDocuments(this.keys);
    const original = await this.as(
      session,
      async (tx, { id }) => {
        const { snapshot } = await new ContractSigning(this.keys).get(tx, id);
        return {
          ...(await documents.original(tx, id)),
          email: snapshot.external?.email ?? "계약 상대방",
          at: await companyTime(tx),
        };
      },
      { shown },
    );
    const copy = await documents.copy(original.pdf, original);
    await this.as(session, (tx, { id }) => documents.record(tx, id, copy, null), {
      write: true,
      shown,
    });
    return { number: original.number, copy };
  }

  leave(session: unknown) {
    return this.as(session, (tx) => tx.execute(sql`select app_econtract_leave()`));
  }
}
