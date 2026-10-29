import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { AccessDeniedError } from "./errors";
import { auditLogs } from "./schema";

// 접속 문맥을 지정하는 유일한 통로(PRD 14.4-8, 14.4-10). 트랜잭션 안에서 고객사·처리 주체를 지정하고
// 앱 전용 역할로 바꿔 RLS가 적용되게 한다.
// - system: 효력일 반영, 샘플 생성, 로그인 처리 같은 시스템 처리. 고객사 안 전체를 본다.
// - user: 로그인 사용자. 그 사람의 역할과 범위 안에서만 본다.
export type Actor = { kind: "system" } | { kind: "user"; userId: string };

export type ContextOptions = {
  // 오늘 날짜를 직접 지정(테스트, 날짜를 맞춰야 하는 처리). 없으면 고객사 시간대 기준 오늘
  today?: string;
  // 지금 시각을 지정하면 그 시각의 고객사 날짜가 오늘이 된다
  now?: Date;
};

export async function withContext<T>(
  db: Db,
  tenantId: string,
  actor: Actor | null,
  fn: (tx: Tx) => Promise<T>,
  opts: ContextOptions = {},
) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`
      select set_config('app.tenant_id', ${tenantId}, true),
        set_config('app.actor', ${actor?.kind ?? ""}, true),
        set_config('app.user_id', ${actor?.kind === "user" ? actor.userId : ""}, true),
        set_config('app.today', ${opts.today ?? ""}, true),
        set_config('app.as_of', '', true)
    `);
    if (!opts.today && opts.now) {
      await tx.execute(sql`
        select set_config('app.today',
          ((${opts.now.toISOString()}::timestamptz) at time zone t.timezone)::date::text, true)
        from tenants t where t.id = ${tenantId}
      `);
    }
    await tx.execute(sql`set local role app_user`);
    return fn(tx);
  });
}

// 로그인 사용자 문맥. 권한 밖 요청이 거부되면 작업은 되돌리고 거부 기록만 남긴다.
export async function withUser<T>(
  db: Db,
  user: { tenantId: string; userId: string },
  fn: (tx: Tx) => Promise<T>,
  opts: ContextOptions = {},
) {
  const actor: Actor = { kind: "user", userId: user.userId };
  try {
    return await withContext(db, user.tenantId, actor, fn, opts);
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      await withContext(
        db,
        user.tenantId,
        actor,
        (tx) =>
          tx.insert(auditLogs).values({
            action: "access.denied",
            targetType: error.attempt.targetType,
            targetId: error.attempt.targetId,
            asOf: error.attempt.asOf,
            detail: { attempted: error.attempt.action, reason: error.message },
          }),
        opts,
      );
    }
    throw error;
  }
}

export async function currentActor(tx: Tx): Promise<Actor | null> {
  const result = await tx.execute(sql`select app_is_system() as system, app_user_id() as user_id`);
  const row = result.rows[0] as { system: boolean; user_id: string | null };
  if (row.system) return { kind: "system" };
  return row.user_id ? { kind: "user", userId: row.user_id } : null;
}

// 규칙 검사처럼 고객사 전체를 봐야 하는 내부 처리를 시스템 문맥으로 잠시 실행한다.
// 권한 검사를 마친 뒤에만 쓴다. 작성자·확정자 기록을 위해 사용자 ID는 그대로 둔다.
export async function asSystem<T>(tx: Tx, fn: () => Promise<T>) {
  const before = await tx.execute(sql`select current_setting('app.actor', true) as actor`);
  const actor = (before.rows[0] as { actor: string | null }).actor ?? "";
  await tx.execute(sql`select set_config('app.actor', 'system', true)`);
  try {
    return await fn();
  } finally {
    await tx.execute(sql`select set_config('app.actor', ${actor}, true)`);
  }
}

// 조회 기준일. 리더·지정 범위 HR은 이 날짜에 범위 조직 소속이던 사원을 본다(PRD 14.4-10).
export async function setAsOf(tx: Tx, date: string | null) {
  await tx.execute(sql`select set_config('app.as_of', ${date ?? ""}, true)`);
}

export async function todayOf(tx: Tx): Promise<string> {
  const result = await tx.execute(sql`select app_today()::text as today`);
  return (result.rows[0] as { today: string }).today;
}
