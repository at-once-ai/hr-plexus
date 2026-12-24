import assert from "node:assert/strict";
import type { Db } from "@/db/client";
import { setupAuthCompany } from "@/test/auth-fixture";
import {
  appCanCreateInPublic,
  functionSearchPaths,
  PLAIN_FUNCTIONS,
  recordedChanges,
  shadowedResults,
} from "@/test/function-shadow";

export async function functionSearchPathPostgresCases(db: Db) {
  assert.deepEqual(await functionSearchPaths(db), { definers: [], invokers: PLAIN_FUNCTIONS });
  const result = await shadowedResults(db, await setupAuthCompany(db));
  assert.equal(result.hr, false);
  assert.ok(result.facts > 0);
  assert.equal(result.stolen, 0);
  assert.equal(await recordedChanges(db, result.changeId), 1);
  assert.equal(await appCanCreateInPublic(db), false);
  console.log("함수검색순서 PG1 전체함수설정·임시표 역할상승/상태변조/감사누락 차단 통과(신규1종)");
}
