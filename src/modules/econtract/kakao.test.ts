import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EnvError, kakaoDeliveryMode, type RecordKeys } from "@/config/env";
import { disableUser } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import type { TransactionalEmail } from "@/modules/email/sender";
import { FIELD_KEYS, RecordCards } from "@/modules/hris";
import { createTestDb } from "@/test/db";
import { COMPANY, FREELANCE, freelanceContent, PERSON, tokenOf } from "@/test/external-fixture";
import { setupSigning } from "@/test/signing-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";
import { ContractDocuments } from "./documents";
import { ContractExternal } from "./external";
import { externalChannel, parseExternal, parsePhone } from "./external-party";
import { contractKakaoMessage, type KakaoMessage, sendKakao } from "./kakao";
import { notifyContract, testLinkAvailable } from "./mail";
import { contractDeliveries, contractSignatures } from "./schema";
import { ContractSigning } from "./signing";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };

async function internalFresh() {
  const c = await setupSigning(t.db);
  const exec = await c.open("exec");
  const member = await c.open("a1");
  const { code } = await c.enroll(exec);
  const id = await c.requested();
  const company = () =>
    exec.run((tx, s) =>
      c.signing.sign(tx, s, c.input(id, { signature: DRAWN, code: code() }), c.client),
    );
  const employee = (over: Record<string, unknown> = {}) =>
    member.run((tx, s) => c.signing.sign(tx, s, c.input(id, over), c.client));
  return { c, id, company, employee };
}

async function externalReady(channel: "email" | "kakao" | "both") {
  const c = await setupSigning(t.db);
  const exec = await c.open("exec");
  const { code } = await c.enroll(exec);
  const external = new ContractExternal(t.db, () => c.contractKeys, c.now);
  const { id } = await c.as("hrAll", (tx) =>
    c.drafts.create(tx, {
      external: { ...PERSON, channel },
      companySignerId: c.users.exec,
      template: FREELANCE,
      content: freelanceContent(),
    }),
  );
  await c.as("hrAll", (tx) => c.drafts.request(tx, id, 1, 7));
  await exec.run((tx, s) =>
    c.signing.sign(tx, s, c.input(id, { signature: DRAWN, code: code() }), c.client),
  );
  const enter = (token: string, over: Record<string, unknown> = {}) =>
    external.verify(token, { notice: true, name: PERSON.name, phone: PERSON.phone, ...over });
  return { c, id, external, enter };
}

describe("전자계약 카카오톡 알림톡 (D5~D8, 시험용)", () => {
  it("메시지에는 회사명과 계약 이름만 넣고 금액은 넣지 않으며, 운영·차단 설정에서는 보내지 않는다", async () => {
    const ext = contractKakaoMessage("01012345678", {
      id: "doc-1",
      kind: "turn",
      company: "합성회사\r\n줄바꿈",
      contractName: "프리랜서 계약서",
      link: "TOKEN_ABC",
    });
    expect(ext.buttonLabel).toBe("계약서 확인");
    expect(ext.buttonUrl).toContain("/sign#token=TOKEN_ABC");
    expect(ext.text).toContain("합성회사");
    expect(ext.text).toContain("프리랜서 계약서");
    expect(ext.fallbackSmsText).toContain("/sign#token=TOKEN_ABC");
    expect(ext.fallbackSmsText).toContain("본인 확인 뒤");
    expect(/[\r\n]/.test(ext.company)).toBe(false);

    const emp = contractKakaoMessage("01012345678", {
      id: "doc-2",
      kind: "completed",
      company: "합성회사",
      contractName: "근로계약서(정규직)",
    });
    expect(emp.buttonLabel).toBe("완료된 계약서 보기");
    expect(emp.buttonUrl).toContain("/econtract/received/doc-2");
    expect(emp.fallbackSmsText).toContain("로그인 뒤");
    expect(await sendKakao(emp)).toEqual({ status: "mocked", fallbackSms: false });

    vi.stubEnv("ECONTRACT_KAKAO_MODE", "disabled");
    expect(testLinkAvailable()).toBe(false);
    expect(() =>
      contractKakaoMessage("01012345678", {
        id: "doc-1",
        kind: "turn",
        company: "합성회사",
        contractName: "계약서",
      }),
    ).toThrow("CONTRACT_KAKAO_NOT_ALLOWED");
    await expect(sendKakao(emp)).rejects.toThrow("KAKAO_DELIVERY_DISABLED");

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ECONTRACT_KAKAO_MODE", "mock");
    expect(() => kakaoDeliveryMode()).toThrow(EnvError);
    expect(testLinkAvailable()).toBe(false);

    vi.stubEnv("ECONTRACT_KAKAO_MODE", "disabled");
    expect(kakaoDeliveryMode()).toBe("disabled");
  });

  it("외부인 안내 방법과 휴대폰 번호 길이·제어문자를 검증한다", () => {
    expect(externalChannel(parseExternal(PERSON))).toBe("email");
    expect(parseExternal({ ...PERSON, channel: "email" })).toEqual({
      ...PERSON,
      phone: "01012345678",
    });
    expect(parseExternal({ ...PERSON, channel: "kakao" }).channel).toBe("kakao");
    expect(parseExternal({ ...COMPANY, channel: "both" }).channel).toBe("both");
    for (const channel of ["sms", "", null, 1])
      expect(() => parseExternal({ ...PERSON, channel }), String(channel)).toThrow("안내 방법");
    for (const phone of [
      "010-1234-5678\n",
      "010\r12345678",
      `${" ".repeat(25)}01012345678`,
      "010\u000012345678",
    ])
      expect(() => parsePhone(phone), JSON.stringify(phone)).toThrow("휴대폰");
  });

  it("외부인 계약에서 카카오톡만 고르면 서명 요청은 알림톡만, 완료 때는 메일(PDF 첨부)과 알림톡을 함께 보낸다", async () => {
    const { c, id, external, enter } = await externalReady("kakao");
    const emails: TransactionalEmail[] = [];
    const kakaos: KakaoMessage[] = [];
    const send = (user: Parameters<typeof c.as>[0], resend = false) =>
      notifyContract((fn) => c.as(user, fn), id, {
        resend,
        keys: () => c.contractKeys,
        sender: async (m) => {
          emails.push(m);
          return "mocked";
        },
        kakaoSender: async (m) => {
          kakaos.push(m);
          return { status: "mocked", fallbackSms: false };
        },
      });

    // 회사 서명 직후(서명 요청): 외부인은 카카오톡만 보낸다.
    expect(await send("exec")).toBe("mocked");
    expect(emails).toHaveLength(0);
    expect(kakaos).toHaveLength(1);
    expect(kakaos[0]).toMatchObject({
      to: "01012345678",
      kind: "turn",
      contractName: "프리랜서(업무위탁) 계약서",
      buttonLabel: "계약서 확인",
    });
    // 알림톡과 대체 문자에는 금액이나 업무 세부 내용을 넣지 않는다(D7).
    expect(kakaos[0].text).not.toMatch(/7,000,000|7000000|합성 디자인/);
    expect(kakaos[0].fallbackSmsText).not.toMatch(/7,000,000|7000000|합성 디자인/);

    // 본인 확인 5번 실패로 링크가 잠기면 다시 보내기로 새 알림톡 링크를 발급해 잠금을 푼다.
    const firstToken = kakaos[0].buttonUrl.split("#token=")[1];
    for (let i = 0; i < 5; i++)
      await expect(enter(firstToken, { phone: "010-0000-0000" })).rejects.toThrow();
    await expect(external.open(firstToken)).rejects.toMatchObject({ code: "CONFLICT" });
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    kakaos.length = 0;
    expect(await send("hrAll", true)).toBe("mocked");
    expect(emails).toHaveLength(0);
    expect(kakaos).toHaveLength(1);
    const token = kakaos[0].buttonUrl.split("#token=")[1];
    expect(token).toHaveLength(43);
    expect(token).not.toBe(firstToken);
    await expect(external.open(firstToken)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // 알림톡 버튼의 새 링크로 외부인이 본인 확인 뒤 서명 완료한다.
    const session = await enter(token);
    emails.length = 0;
    kakaos.length = 0;
    const done = await external.sign(
      session,
      {
        id,
        expectedRevision: 1,
        consent: true,
        signature: { type: "typed", name: PERSON.name },
        name: PERSON.name,
        phone: PERSON.phone,
      },
      c.client,
      async (m) => {
        emails.push(m);
        return "mocked";
      },
      async (m) => {
        kakaos.push(m);
        return { status: "mocked", fallbackSms: true };
      },
    );
    expect(done).toEqual({ completed: true, mail: "mocked" });
    // 완료본 메일은 두 사람 모두에게 항상 PDF 첨부로 보내고, 외부인에게는 알림톡도 보낸다(D6).
    expect(emails.map((e) => [e.to, Boolean(e.attachments?.length)])).toEqual([
      [c.email("exec"), true],
      [PERSON.email, true],
    ]);
    expect(kakaos).toHaveLength(1);
    expect(kakaos[0]).toMatchObject({ to: "01012345678", kind: "completed" });
    // 완료 메일과 완료 알림톡은 같은 링크를 써서 먼저 보낸 링크가 무효가 되지 않는다.
    const emailToken = tokenOf(emails[1]);
    const kakaoToken = kakaos[0].buttonUrl.split("#token=")[1];
    expect(kakaoToken).toBe(emailToken);
    expect((await external.open(kakaoToken)).template).toBe("프리랜서(업무위탁) 계약서");

    // 문자 대체 발송 기록이 history와 DB에 남고, 감사 로그에는 번호가 남지 않는다.
    const history = await c.as("hrAll", (tx) =>
      new ContractDocuments(() => c.contractKeys).history(tx, id),
    );
    const kakaoDone = history.deliveries.find(
      (d) => d.kind === "completed" && d.channel === "kakao",
    );
    expect(kakaoDone).toMatchObject({
      party: "employee",
      channel: "kakao",
      status: "mocked",
      fallbackSms: true,
      attachment: null,
    });
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
    expect(JSON.stringify(logs)).not.toContain("01012345678");
  });

  it("외부인 계약에서 둘 다를 고르면 같은 링크를 담아 보내고, 한 채널만 실패하면 그 채널만 새 링크로 다시 보낸다", async () => {
    const { c, id, external } = await externalReady("both");
    const emails: TransactionalEmail[] = [];
    const kakaos: KakaoMessage[] = [];
    let failKakao = true;
    const send = (user: Parameters<typeof c.as>[0], resend = false) =>
      notifyContract((fn) => c.as(user, fn), id, {
        resend,
        keys: () => c.contractKeys,
        sender: async (m) => {
          emails.push(m);
          return "mocked";
        },
        kakaoSender: async (m) => {
          kakaos.push(m);
          if (failKakao) throw new Error("합성 알림톡 실패");
          return { status: "mocked", fallbackSms: false };
        },
      });
    // 1차 발송: 메일은 성공하고 알림톡만 실패. 둘 다 같은 링크를 받는다.
    expect(await send("exec")).toBe("failed");
    expect(emails).toHaveLength(1);
    expect(kakaos).toHaveLength(1);
    const firstEmailToken = tokenOf(emails[0]);
    expect(kakaos[0].buttonUrl.split("#token=")[1]).toBe(firstEmailToken);
    expect((await external.open(firstEmailToken)).available).toBe(true);

    // 2차 재발송: 실패한 알림톡만 다시 보내고 새 링크가 발급되며 앞 링크는 무효화된다.
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    emails.length = 0;
    kakaos.length = 0;
    failKakao = false;
    expect(await send("hrAll", true)).toBe("mocked");
    expect(emails).toHaveLength(0);
    expect(kakaos).toHaveLength(1);
    const nextToken = kakaos[0].buttonUrl.split("#token=")[1];
    expect(nextToken).not.toBe(firstEmailToken);
    await expect(external.open(firstEmailToken)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await external.open(nextToken)).available).toBe(true);
  });

  it("직원이 서명할 때 번호를 적으면 완료본 메일과 알림톡을 함께 보내고, 실패한 채널만 다시 보낸다", async () => {
    const { c, id, company, employee } = await internalFresh();
    await company();

    // 잘못된 휴대폰 번호는 거절한다.
    for (const bad of ["", "02-123-4567", "abc", 123])
      await expect(employee({ kakaoPhone: bad }), String(bad)).rejects.toMatchObject({
        code: "INPUT",
      });

    // 유효한 번호(+82 형식 포함)를 적어 서명한다.
    await employee({ deliverTo: "private@synthetic.test", kakaoPhone: "+82 10-5555-6666" });

    // 번호는 암호화돼 HR에게만 보이고 회사 서명자·DB 평문·감사 로그에는 나오지 않는다.
    const [round] = await c.as("hrAll", (tx) => c.signing.rounds(tx, id));
    expect(round.signatures.map((s) => s.kakaoPhone)).toEqual([undefined, "01055556666"]);
    expect(JSON.stringify(await c.as("exec", (tx) => c.signing.get(tx, id)))).not.toContain(
      "55556666",
    );
    const saved = await t.db
      .select()
      .from(contractSignatures)
      .where(eq(contractSignatures.documentId, id));
    expect(JSON.stringify(saved)).not.toContain("55556666");

    // 1차 발송: 메일은 모두 성공하고 알림톡만 실패한다.
    const emails: TransactionalEmail[] = [];
    const kakaos: KakaoMessage[] = [];
    let failKakao = true;
    const send = (user: Parameters<typeof c.as>[0], resend = false) =>
      notifyContract((fn) => c.as(user, fn), id, {
        resend,
        keys: () => c.contractKeys,
        sender: async (m) => {
          emails.push(m);
          return "mocked";
        },
        kakaoSender: async (m) => {
          kakaos.push(m);
          if (failKakao) throw new Error("합성 알림톡 실패");
          return { status: "mocked", fallbackSms: true };
        },
      });
    expect(await send("a1")).toBe("failed");
    expect(emails.map((e) => e.to)).toEqual([c.email("exec"), "private@synthetic.test"]);
    expect(kakaos).toHaveLength(1);
    expect(kakaos[0].buttonUrl).toContain(`/econtract/received/${id}`);
    expect(kakaos[0].text).not.toMatch(/3,500,000|3500000/);

    // 2차 재발송: 실패한 알림톡만 다시 보내고 이미 성공한 메일은 다시 보내지 않는다.
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    emails.length = 0;
    kakaos.length = 0;
    failKakao = false;
    expect(await send("hrAll", true)).toBe("mocked");
    expect(emails).toHaveLength(0);
    expect(kakaos).toHaveLength(1);
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
    expect(JSON.stringify(logs)).not.toContain("55556666");
  });

  it("계정이 중지된 직원에게는 완료 카카오톡을 보내지 않고, 개인 메일이 없으면 회사 서명자에게 중복 발송하지 않는다", async () => {
    const { c, id, company, employee } = await internalFresh();
    await company();
    // 개인 메일을 따로 정하지 않고 카카오톡 번호만 적었다.
    await employee({ kakaoPhone: "010-7777-8888" });
    const emails: string[] = [];
    const kakaos: KakaoMessage[] = [];
    const send = (user: Parameters<typeof c.as>[0], resend: boolean, failTo = "") =>
      notifyContract((fn) => c.as(user, fn), id, {
        resend,
        keys: () => c.contractKeys,
        sender: async (m) => {
          if (m.to === failTo) throw new Error("합성 실패");
          emails.push(m.to);
          return "mocked";
        },
        kakaoSender: async (m) => {
          kakaos.push(m);
          return { status: "mocked", fallbackSms: false };
        },
      });
    // 1차 발송: 회사 메일과 알림톡은 성공하고 직원 로그인 메일만 실패한다.
    expect(await send("a1", false, c.email("a1"))).toBe("failed");
    await c.as("admin", (tx) => disableUser(tx, c.users.a1));
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    emails.length = 0;
    kakaos.length = 0;
    // 직원 계정이 중지돼 보낼 수 없으며, 이미 받은 회사 서명자에게 중복 발송하지 않는다.
    expect(await send("hrAll", true)).toBe("unreachable");
    expect(emails).toEqual([]);
    expect(kakaos).toEqual([]);
  });

  it("DB 함수는 권한 밖 호출과 잘못된 채널·첨부·대체문자 조합을 막는다", async () => {
    const { c, id, company, employee } = await internalFresh();
    const other = await setupSigning(t.db);

    // 권한 없는 사용자와 타사는 대상 조회·발송 시작을 할 수 없다.
    for (const who of [
      () =>
        c.as("lead2", (tx) =>
          tx.execute(sql`select * from app_econtract_mail_targets(${id}::uuid)`),
        ),
      () =>
        other.as("hrAll", (tx) =>
          tx.execute(sql`select * from app_econtract_mail_targets(${id}::uuid)`),
        ),
    ])
      expect((await who()).rows).toEqual([]);

    // 서명 대기 중에는 내부 직원/회사 서명자에게 카카오톡 시도를 남길 수 없다.
    await c.as("exec", async (tx) => {
      const companyKakao = await tx.execute(
        sql`select app_econtract_start_delivery(${crypto.randomUUID()}::uuid, ${id}::uuid, 1, 'turn', 'company', 'kakao') as ok`,
      );
      expect(companyKakao.rows[0].ok).toBe(false);
    });
    await company();
    await c.as("a1", async (tx) => {
      const internalTurnKakao = await tx.execute(
        sql`select app_econtract_start_delivery(${crypto.randomUUID()}::uuid, ${id}::uuid, 1, 'turn', 'employee', 'kakao') as ok`,
      );
      expect(internalTurnKakao.rows[0].ok).toBe(false);
      const badChannel = await tx.execute(
        sql`select app_econtract_start_delivery(${crypto.randomUUID()}::uuid, ${id}::uuid, 1, 'turn', 'employee', 'sms') as ok`,
      );
      expect(badChannel.rows[0].ok).toBe(false);
    });

    await employee({ deliverTo: "private@synthetic.test", kakaoPhone: "010-7777-8888" });

    // 내부 완료 계약에는 외부인 링크를 만들 수 없고, 카카오톡 시도에 PDF 첨부 해시를 붙일 수 없다.
    await c.as("a1", async (tx) => {
      const link = await tx.execute(
        sql`select app_econtract_issue_link(${id}::uuid, ${"a".repeat(64)}) as ok`,
      );
      expect(link.rows[0].ok).toBe(false);

      const kakaoAttempt = crypto.randomUUID();
      const started = await tx.execute(
        sql`select app_econtract_start_delivery(${kakaoAttempt}::uuid, ${id}::uuid, 1, 'completed', 'employee', 'kakao') as ok`,
      );
      expect(started.rows[0].ok).toBe(true);
      const attached = await tx.execute(
        sql`select app_econtract_attach_delivery(${kakaoAttempt}::uuid, ${"b".repeat(64)}) as ok`,
      );
      expect(attached.rows[0].ok).toBe(false);
      // 실패 상태에서는 문자 대체 발송 표시를 할 수 없다.
      const failedSms = await tx.execute(
        sql`select app_econtract_finish_delivery(${kakaoAttempt}::uuid, 'failed', true) as ok`,
      );
      expect(failedSms.rows[0].ok).toBe(false);

      const emailAttempt = crypto.randomUUID();
      await tx.execute(
        sql`select app_econtract_start_delivery(${emailAttempt}::uuid, ${id}::uuid, 1, 'completed', 'employee', 'email')`,
      );
      // 메일 시도에 문자 대체 발송 표시를 할 수 없다.
      const wrongSms = await tx.execute(
        sql`select app_econtract_finish_delivery(${emailAttempt}::uuid, 'mocked', true) as ok`,
      );
      expect(wrongSms.rows[0].ok).toBe(false);
      await tx.execute(
        sql`select app_econtract_finish_delivery(${kakaoAttempt}::uuid, 'failed', false)`,
      );
      await tx.execute(
        sql`select app_econtract_finish_delivery(${emailAttempt}::uuid, 'failed', false)`,
      );
    });

    // 직원 계정이 중지되면 개인 메일로만 다시 보내고 로그인이 필요한 카카오톡은 보내지 않는다.
    await c.as("admin", (tx) => disableUser(tx, c.users.a1));
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    const emails: string[] = [];
    const kakaos: KakaoMessage[] = [];
    expect(
      await notifyContract((fn) => c.as("hrAll", fn), id, {
        resend: true,
        keys: () => c.contractKeys,
        sender: async (m) => {
          emails.push(m.to);
          return "mocked";
        },
        kakaoSender: async (m) => {
          kakaos.push(m);
          return { status: "mocked", fallbackSms: false };
        },
      }),
    ).toBe("mocked");
    expect(emails).toContain("private@synthetic.test");
    expect(kakaos).toHaveLength(0);
    const rows = await t.db
      .select()
      .from(contractDeliveries)
      .where(and(eq(contractDeliveries.documentId, id), eq(contractDeliveries.channel, "kakao")));
    expect(rows.every((r) => r.status === "failed")).toBe(true);
  });

  it("직원이 입력한 카카오톡 번호를 인사기록(basic.phone)과 대조하고, 불일치하면 카톡 발송을 보류했다가 일치 수정 후 재발송한다", async () => {
    const c = await setupSigning(t.db);
    await subscribeForTest(t.db, c.tenantId, ["hris"]);
    const cardKeys: RecordKeys = {
      active: "card_v1",
      keys: new Map([["card_v1", randomBytes(32)]]),
    };
    const cards = new RecordCards(() => cardKeys);
    const signing = new ContractSigning(() => c.contractKeys, c.factor, cards);
    await c.as("admin", (tx) =>
      cards.configure(tx, 0, Object.fromEntries(FIELD_KEYS.map((k) => [k, true]))),
    );
    await c.as("hrAll", (tx) =>
      cards.save(
        tx,
        c.people.a1,
        "basic",
        0,
        [{ phone: "010-1111-2222", personalEmail: "card-personal@synthetic.test" }],
        "인사기록 등록",
      ),
    );

    const exec = await c.open("exec");
    const { code } = await c.enroll(exec);
    const member = await c.open("a1");
    const id = await c.requested();
    // 0) 회사 서명 전(직원 차례 아님)에는 checkEmployeePhone·employeePersonalEmail을 거부한다.
    await expect(
      c.as("a1", (tx) => signing.checkEmployeePhone(tx, id, "010-1111-2222")),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(c.as("a1", (tx) => signing.employeePersonalEmail(tx, id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    c.advance(30);
    await exec.run((tx, s) =>
      signing.sign(tx, s, c.input(id, { signature: DRAWN, code: code() }), c.client),
    );

    // 1) 서명 차례 번호 대조·개인 이메일 조회: 일치·불일치 판정, 키 오류 시 unverified, 회사 서명자·타 직원·HR은 거부
    expect(await c.as("a1", (tx) => signing.checkEmployeePhone(tx, id, "010-1111-2222"))).toEqual({
      match: "matched",
    });
    expect(await c.as("a1", (tx) => signing.checkEmployeePhone(tx, id, "010-9999-8888"))).toEqual({
      match: "mismatch",
    });
    expect(await c.as("a1", (tx) => signing.employeePersonalEmail(tx, id))).toEqual({
      email: "card-personal@synthetic.test",
    });
    const brokenCards = new RecordCards(() => ({
      active: "broken",
      keys: new Map([["broken", randomBytes(32)]]),
    }));
    const brokenSigning = new ContractSigning(() => c.contractKeys, c.factor, brokenCards);
    expect(
      await c.as("a1", (tx) => brokenSigning.checkEmployeePhone(tx, id, "010-1111-2222")),
    ).toEqual({ match: "unverified" });
    for (const actor of ["exec", "m2", "hrAll"] as const)
      await expect(
        c.as(actor, (tx) => signing.checkEmployeePhone(tx, id, "010-1111-2222")),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // 2) 불일치 번호로 그대로 서명: 계약은 완료되고 완료본 메일은 정상 발송되나 카카오톡 자동 발송은 보류된다.
    const signed = await member.run((tx, s) =>
      signing.sign(
        tx,
        s,
        c.input(id, { deliverTo: "private@synthetic.test", kakaoPhone: "010-9999-8888" }),
        c.client,
      ),
    );
    expect(signed).toEqual({ id, completed: true });
    // 완료 후에는 더 이상 checkEmployeePhone을 부를 수 없다.
    await expect(
      c.as("a1", (tx) => signing.checkEmployeePhone(tx, id, "010-1111-2222")),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const emails: TransactionalEmail[] = [];
    const kakaos: KakaoMessage[] = [];
    const send = (user: Parameters<typeof c.as>[0], resend = false, useCards = cards) =>
      notifyContract((fn) => c.as(user, fn), id, {
        resend,
        keys: () => c.contractKeys,
        cards: useCards,
        sender: async (m) => {
          emails.push(m);
          return "mocked";
        },
        kakaoSender: async (m) => {
          kakaos.push(m);
          return { status: "mocked", fallbackSms: false };
        },
      });
    expect(await send("a1")).toBe("mocked");
    expect(emails.map((e) => e.to)).toEqual([c.email("exec"), "private@synthetic.test"]);
    expect(kakaos).toHaveLength(0);

    // HR은 불일치 기록을 확인하고, 회사 서명자·감사 로그에는 번호와 불일치 정보가 노출되지 않는다.
    const rounds = await c.as("hrAll", (tx) => signing.rounds(tx, id));
    expect(rounds[0].signatures.find((s) => s.party === "employee")).toMatchObject({
      kakaoPhone: "01099998888",
      kakaoPhoneCheck: "mismatch",
    });
    const companyView = await c.as("exec", (tx) => signing.get(tx, id));
    expect(JSON.stringify(companyView)).not.toMatch(/99998888|mismatch|kakaoPhone/);
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
    expect(JSON.stringify(logs)).not.toMatch(/99998888|11112222|mismatch/);

    // 3) 인사기록이 불일치이거나 키 오류·항목 꺼짐 상태여도 재발송 시 카카오톡은 계속 보류된다(fail-closed).
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    emails.length = 0;
    kakaos.length = 0;
    expect(await send("hrAll", true)).toBe("mocked");
    expect(kakaos).toHaveLength(0);

    await c.as("admin", (tx) => cards.configure(tx, 1, { "basic.phone": false }));
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    emails.length = 0;
    kakaos.length = 0;
    expect(await send("hrAll", true)).toBe("mocked");
    expect(kakaos).toHaveLength(0);

    await c.as("admin", (tx) => cards.configure(tx, 2, { "basic.phone": true }));
    // 키 오류로 복호화가 실패해도 fail-closed로 보류를 유지한다.
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    emails.length = 0;
    kakaos.length = 0;
    expect(await send("hrAll", true, brokenCards)).toBe("mocked");
    expect(kakaos).toHaveLength(0);

    // 4) HR이 직원과 개별 확인 후 인사기록 휴대폰 번호를 일치하게 수정하고 재발송하면 보류됐던 카톡만 전송된다.
    const card = await c.as("hrAll", (tx) => cards.card(tx, c.people.a1, "basic"));
    const rowId = card.sections.find((s) => s.section === "basic")?.rows[0].id;
    await c.as("hrAll", (tx) =>
      cards.save(
        tx,
        c.people.a1,
        "basic",
        1,
        [{ id: rowId, phone: "010-9999-8888" }],
        "번호 변경 확인",
      ),
    );
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    emails.length = 0;
    kakaos.length = 0;
    expect(await send("hrAll", true)).toBe("mocked");
    expect(emails).toHaveLength(0);
    expect(kakaos).toHaveLength(1);
    expect(kakaos[0]).toMatchObject({ to: "01099998888", kind: "completed" });
  });
});
