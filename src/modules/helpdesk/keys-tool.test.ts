import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { helpdeskKeys, helpdeskModelConfig } from "@/config/env";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { withUser } from "@/modules/auth";
import { TODAY } from "@/test/auth-fixture";
import { setupPolicyCompany } from "@/test/policy-publish-fixture";
import { Inquiries } from "./inquiries";
import { PolicyPackageLinks } from "./package-links";
import { PolicyPackageViews } from "./package-view";
import { Regulations } from "./regulations";

// 운영자가 실제로 실행하는 키 도구를 파일 DB에서 돌린다. 서비스 함수만 부르면 도구의 누락을 잡지 못한다.
const root = mkdtempSync(join(tmpdir(), "hr-plexus-keys-"));
const live = join(root, "live"),
  backup = join(root, "backup");
const secret = () => randomBytes(32).toString("base64");
const old = secret(),
  next = secret();
const envOf = (active: string, map: Record<string, string>) => ({
  HELPDESK_ACTIVE_KEY_VERSION: active,
  HELPDESK_ENCRYPTION_KEYS: JSON.stringify(map),
});
const oldOnly = envOf("old", { old }),
  both = envOf("next", { old, next }),
  nextOnly = envOf("next", { next });
type Env = ReturnType<typeof envOf>;

let ids: {
  tenant: string;
  other: string;
  hr: string;
  member: string;
  draft: string;
  inquiry: string;
};
let before: unknown;
// tsx CLI는 자식을 한 번 더 띄워 시간 초과 때 남을 수 있으므로 같은 프로세스에서 실행한다.
const tool = (command: string, dir: string, env: Env, tenant = ids.tenant) =>
  new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      ["--import", "tsx", "scripts/helpdesk-keys.mts", command, tenant],
      { env: { ...process.env, ...env, PGLITE_DATA_DIR: dir }, timeout: 90_000 },
      (_, stdout, stderr) => resolve({ code: child.exitCode, output: `${stdout}${stderr}` }),
    );
  });
const failure = { code: 1, output: expect.stringContaining("규정 키 처리 실패") };
// 화면과 직원이 보는 값, 과거 판의 UUID 연결까지 한 번에 읽는다.
async function snapshot(dir: string, env: Env) {
  const { client, db } = createDb(dir);
  try {
    const keys = () => helpdeskKeys(env);
    const as = <T>(user: string, fn: Parameters<typeof withUser<T>>[2]) =>
      withUser(db, { tenantId: ids.tenant, userId: user }, fn, { today: TODAY });
    const views = new PolicyPackageViews(keys),
      links = new PolicyPackageLinks(keys),
      regulations = new Regulations(keys);
    const shown = await as(ids.member, (tx) => regulations.list(tx));
    return {
      shown,
      details: await as(ids.member, async (tx) => {
        const all = [];
        for (const i of shown.items) all.push(await regulations.read(tx, i.id));
        return all;
      }),
      edit: await as(ids.hr, (tx) => views.edit(tx, ids.draft)),
      first: await as(ids.hr, (tx) => views.bundle(tx, ids.draft, 1)),
      firstLinks: await as(ids.hr, (tx) => links.readLinkState(tx, ids.draft, 1)),
      state: await as(ids.hr, (tx) => views.state(tx, ids.draft)),
      cases: await as(ids.hr, (tx) => views.cases(tx, ids.draft)),
      inquiry: await as(ids.hr, (tx) => new Inquiries(keys).read(tx, ids.inquiry)),
    };
  } finally {
    await client.close();
  }
}
// 암호문이 들어 있는 모든 표를 DB에서 찾는다. 새 표가 생기면 이 시험이 빠짐없이 검사한다.
async function keyVersions(dir: string, tenant: string) {
  const { client } = createDb(dir);
  try {
    const { rows } = await client.query<{ t: string }>(
      "select table_name as t from information_schema.columns where table_schema='public' and column_name='sealed' and table_name like 'helpdesk%' order by 1",
    );
    const out: Record<string, string[]> = {};
    for (const { t } of rows) {
      const found = await client.query<{ v: string }>(
        `select distinct sealed->>'keyVersion' as v from "${t}" where sealed is not null and tenant_id=$1 order by 1`,
        [tenant],
      );
      out[t] = found.rows.map((r) => r.v);
    }
    return out;
  } finally {
    await client.close();
  }
}

beforeAll(async () => {
  const { client, db } = createDb(live);
  try {
    await runMigrations(client);
    const keys = () => helpdeskKeys(oldOnly);
    const c = await setupPolicyCompany(db, keys, () => randomBytes(32));
    // 도구는 20건씩 처리한다. 자료 종류마다 21건을 넘겨 다음 묶음까지 이어지는지 확인한다.
    await c.ready();
    await c.publish();
    for (let i = 0; i < 19; i++) {
      await c.save();
      await c.link();
    }
    await c.ready();
    await c.publish();
    await c.ready();
    const regulations = new Regulations(keys);
    const single = await c.hr((tx) =>
      regulations.createDraft(tx, {
        expectedRevision: 0,
        title: "합성 단독 규정",
        effectiveFrom: TODAY,
        clauses: [{ name: "안내", body: "합성 단독 본문" }],
      }),
    );
    await c.hr((tx) => regulations.publish(tx, single.id, single.revision));
    const inquiry = randomUUID();
    const inquiries = new Inquiries(keys, () => helpdeskModelConfig({ NODE_ENV: "test" }));
    // 도구는 실제 시각으로 만료를 판단하므로 문의는 오늘 접수한다.
    for (let i = 0; i < 21; i++)
      await withUser(db, { tenantId: c.tenantId, userId: c.users.a1 }, (tx) =>
        inquiries.create(tx, {
          id: i ? randomUUID() : inquiry,
          question: "합성 문의 원문",
          confirmed: true,
        }),
      );
    // 같은 DB의 다른 회사. 도구는 지정한 회사만 바꾸므로 따로 교체해야 한다.
    const other = await setupPolicyCompany(db, keys, () => randomBytes(32));
    await other.save();
    await other.link();
    ids = {
      tenant: c.tenantId,
      other: other.tenantId,
      hr: c.users.hrAll,
      member: c.users.a1,
      draft: c.draftId(),
      inquiry,
    };
  } finally {
    await client.close();
  }
  cpSync(live, backup, { recursive: true });
  before = await snapshot(live, oldOnly);
}, 300_000);
afterAll(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("키 도구 한 번으로 모든 보호 자료를 교체하고 옛 키 없이 같은 내용을 읽는다", async () => {
  const tables = await keyVersions(live, ids.tenant);
  expect(Object.keys(tables)).toHaveLength(5);
  for (const versions of Object.values(tables)) expect(versions).toEqual(["old"]);
  expect(await tool("verify", live, both)).toEqual(failure);
  const rotated = await tool("rotate", live, both);
  expect(rotated.output).toContain("규정 UUID 연결 22판의 활성 키 검증 통과");
  expect(rotated.code).toBe(0);
  for (const versions of Object.values(await keyVersions(live, ids.tenant)))
    expect(versions).toEqual(["next"]);
  const verified = await tool("verify", live, nextOnly);
  expect(verified.code).toBe(0);
  expect(await snapshot(live, nextOnly)).toEqual(before);
  for (const { output } of [rotated, verified]) {
    expect(output).not.toContain("합성");
    for (const value of [old, next]) expect(output).not.toContain(value);
  }
  // 다시 실행해도 바뀌는 것이 없다.
  expect((await tool("rotate", live, nextOnly)).output).toContain("규정 키 교체 0건");
  // 한 회사만 바꾸고 옛 키를 없애면 다른 회사 자료를 열 수 없다. 검증이 이를 알려 준다.
  expect(await tool("verify", live, nextOnly, ids.other)).toEqual(failure);
  expect((await tool("rotate", live, both, ids.other)).code).toBe(0);
  expect((await tool("verify", live, nextOnly, ids.other)).code).toBe(0);
}, 300_000);

test("교체 전 백업은 옛 키가 있어야 복구되고 새 키만으로는 열리지 않는다", async () => {
  const failed = await tool("verify", backup, nextOnly);
  expect(failed).toEqual(failure);
  expect(failed.output).not.toContain("합성");
  await expect(snapshot(backup, nextOnly)).rejects.toMatchObject({ code: "CRYPTO" });
  expect(await snapshot(backup, oldOnly)).toEqual(before);
  expect((await tool("rotate", backup, both)).code).toBe(0);
  expect(await snapshot(backup, nextOnly)).toEqual(before);
}, 300_000);
