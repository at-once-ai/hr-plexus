import { TOTP } from "otpauth";
import type { Db } from "@/db/client";
import { ContractExternal, notifyContract } from "@/modules/econtract";
import { BUILTIN, BUILTIN_REVISION } from "@/modules/econtract/builtin";
import { defaults } from "@/modules/econtract/content";
import type { TransactionalEmail } from "@/modules/email/sender";
import { setupSigning } from "./signing-fixture";

export const PERSON = {
  type: "person",
  name: "외주연",
  email: "outside@synthetic.test",
  phone: "010-1234-5678",
};
export const COMPANY = {
  type: "company",
  company: "합성스튜디오",
  bizNo: "123-45-67890",
  representative: "대표합",
  name: "담당합",
  email: "studio@synthetic.test",
  phone: "01098765432",
};
export const FREELANCE = {
  id: null,
  kind: "freelance",
  revision: BUILTIN_REVISION,
} as const;
export const freelanceContent = (values: Record<string, string> = {}) => ({
  values: {
    ...defaults(BUILTIN.freelance).values,
    "회사 서명자 직함": "대표이사",
    "위탁 업무": "합성 디자인",
    결과물: "합성 시안 3종",
    납기: "2026-12-31",
    "권리 귀속": "대금을 모두 지급하면 회사에 넘어감",
    "계약 시작일": "2026-11-01",
    "계약 종료일": "2026-12-31",
    "계약 대금": "7000000",
    부가가치세: "부가가치세 별도",
    "대금 지급 조건": "결과물 확인 뒤 14일 안에 입금",
    "회사 주소": "합성 회사 주소",
    "회사 대표자": "합성 대표",
    "상대방 주소": "합성 상대방 주소",
    ...values,
  },
  confirmed: true,
});
const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };
export const tokenOf = (message?: TransactionalEmail) =>
  /\/sign#token=([A-Za-z0-9_-]{43})/.exec(message?.text ?? "")?.[1] ?? "";

// 외부인과의 계약. 메일은 보내지 않고 sent에 모은다.
export async function setupExternal(db: Db) {
  const c = await setupSigning(db);
  const exec = await c.open("exec");
  const { secret } = await c.enroll(exec);
  const sent: TransactionalEmail[] = [];
  const sender = async (message: TransactionalEmail) => {
    sent.push(message);
    return "mocked" as const;
  };
  const external = new ContractExternal(db, () => c.contractKeys, c.now);
  const parties = {
    external: PERSON as unknown,
    companySignerId: c.users.exec,
    template: FREELANCE as unknown,
    content: freelanceContent() as unknown,
  };
  type User = Parameters<typeof c.as>[0];
  const notify = (user: User, id: string, resend = false) =>
    notifyContract((fn) => c.as(user, fn), id, { sender, keys: () => c.contractKeys, resend });
  const requestedBy = async (user: User = "hrAll", over: Partial<typeof parties> = {}) => {
    const { id } = await c.as(user, (tx) => c.drafts.create(tx, { ...parties, ...over }));
    await c.as(user, (tx) => c.drafts.request(tx, id, 1, 7));
    return id;
  };
  const companySign = async (id: string, revision = 1) => {
    c.advance(30);
    const code = new TOTP({ secret, algorithm: "SHA1", digits: 6, period: 30 }).generate({
      timestamp: c.now().getTime(),
    });
    // 시간이 많이 지났으면 다시 로그인한다.
    const user = await c.open("exec");
    await user.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(id, { signature: DRAWN, code, expectedRevision: revision }),
        c.client,
      ),
    );
    await notify("exec", id);
    return tokenOf(sent.at(-1));
  };
  const me = { name: PERSON.name, phone: PERSON.phone };
  const enter = (token: string, over: object = {}) =>
    external.verify(token, { notice: true, ...me, ...over });
  const sign = (session: string, id: string, over: object = {}) =>
    external.sign(
      session,
      {
        id,
        expectedRevision: 1,
        consent: true,
        signature: { type: "typed", name: PERSON.name },
        ...me,
        ...over,
      },
      c.client,
      sender,
    );
  return {
    ...c,
    exec,
    sent,
    sender,
    external,
    outside: parties,
    notify,
    requestedBy,
    companySign,
    enter,
    sign,
  };
}
