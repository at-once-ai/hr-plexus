import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Db } from "@/db/client";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  appCanCreateInPublic,
  functionSearchPaths,
  PLAIN_FUNCTIONS,
  recordedChanges,
  shadowedResults,
} from "@/test/function-shadow";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
});
afterAll(async () => {
  await t?.client.close();
});

test("모든 관리자 권한 함수는 임시 스키마를 마지막에 찾고 예외 함수는 정해진 7개뿐이다", async () => {
  expect(await functionSearchPaths(t.db)).toEqual({ definers: [], invokers: PLAIN_FUNCTIONS });
  // 앱 역할이 public에 같은 이름의 함수나 표를 만들어 가릴 수도 없어야 한다.
  expect(await appCanCreateInPublic(t.db)).toBe(false);
});

// 설정 없는 함수가 public. 없이 실제 표를 읽거나 쓰는 곳을 찾는다.
// 쉼표로 이은 표나 따옴표 이름은 놓칠 수 있는 보조 검사다. 주된 검사는 위의 예외 목록이다.
const unqualified = async (db: Db) =>
  (
    await db.execute(sql`
      select p.proname, c.relname from pg_proc p
      join pg_class c on c.relnamespace='public'::regnamespace and c.relkind in ('r','v','p')
      where p.pronamespace='public'::regnamespace and p.proconfig is null
        and p.prosrc ~* ('(from|join|into|update)\\s+' || c.relname || '\\M')`)
  ).rows;

test("표를 읽는 예외 함수는 본문의 실제 표를 모두 public으로 고정한다", async () => {
  expect(await unqualified(t.db)).toEqual([]);
});

test("임시 표로 역할·인사 상태·감사를 가려도 실제 표를 본다", async () => {
  const result = await shadowedResults(t.db, c);
  expect(result.hr).toBe(false);
  expect(result.facts).toBeGreaterThan(0);
  expect(result.stolen).toBe(0);
  expect(await recordedChanges(t.db, result.changeId)).toBe(1);
});

test("대조: 세 함수를 정비 전 상태로 되돌리면 같은 방법으로 실제로 속는다", async () => {
  const undo = new Error("대조 원복");
  await expect(
    t.db.transaction(async (tx) => {
      await tx.execute(sql`alter function app_has_role(text,boolean) set search_path=public`);
      await tx.execute(sql`alter function audit_change() reset search_path`);
      await tx.execute(sql`do $$ begin
        execute replace(pg_get_functiondef('app_emp_state(uuid,date,uuid)'::regprocedure),'public.emp_facts','emp_facts');
      end $$`);
      const db = tx as unknown as Db;
      expect(await unqualified(db)).toEqual(
        expect.arrayContaining([
          { proname: "audit_change", relname: "audit_logs" },
          { proname: "app_emp_state", relname: "emp_facts" },
        ]),
      );
      expect((await functionSearchPaths(db)).definers).toEqual(["app_has_role(text,boolean)"]);
      const result = await shadowedResults(db, c);
      expect(result.hr).toBe(true);
      expect(result.facts).toBe(0);
      expect(result.stolen).toBe(1);
      throw undo;
    }),
  ).rejects.toBe(undo);
  expect((await shadowedResults(t.db, c)).hr).toBe(false);
});
