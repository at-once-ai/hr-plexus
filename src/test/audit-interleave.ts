import type { Tx } from "@/db/client";
import { auditLogs } from "@/modules/auth/schema";

// 제품 훅 없이 감사 INSERT 직후 다른 DB 연결의 쓰기를 끼워 넣는다.
// 중첩 savepoint에서도 같은 검증을 유지한다. 감사 외 쿼리는 원본 그대로 실행한다.
export function afterAuditWrite(tx: Tx, interleave: () => Promise<unknown>): Tx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "transaction")
        return (fn: Parameters<Tx["transaction"]>[0]) =>
          target.transaction((sp) => fn(afterAuditWrite(sp, interleave)));
      if (property === "insert")
        return (table: Parameters<Tx["insert"]>[0]) => {
          const builder = target.insert(table);
          if (table !== auditLogs) return builder;
          return {
            values: async (data: Parameters<typeof builder.values>[0]) => {
              const result = await builder.values(data);
              await interleave();
              return result;
            },
          };
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
