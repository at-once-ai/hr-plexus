import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

// 유료 평가 비용 장부(PRD 14.13-16). 금액은 10억분의 1달러 정수다.
// 부르기 전에 최대 비용을 적고 응답을 받은 뒤 정정하므로, 중간에 멈춰도 쓴 돈을 적게 세지 않는다.
export const EVALUATION_LIMIT = 10_000_000_000;
export class LedgerError extends Error {}

const amountOf = (value: unknown) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new LedgerError("비용 장부를 읽을 수 없습니다. 고치거나 지우지 말고 확인하세요.");
  return value;
};

export function readLedger(path: string): Map<string, number> {
  const entries = new Map<string, number>();
  if (!existsSync(path)) return entries;
  for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
    let row: { id?: unknown; kind?: unknown; amount?: unknown };
    try {
      row = JSON.parse(line) ?? {};
    } catch {
      row = {};
    }
    const known = typeof row.id === "string" && entries.has(row.id);
    if (
      typeof row.id !== "string" ||
      (row.kind === "reserve" ? known : row.kind !== "settle" || !known)
    )
      throw new LedgerError("비용 장부를 읽을 수 없습니다. 고치거나 지우지 말고 확인하세요.");
    entries.set(row.id, amountOf(row.amount));
  }
  return entries;
}
export const totalOf = (entries: Map<string, number>) =>
  [...entries.values()].reduce((sum, amount) => sum + amount, 0);

export class Ledger {
  readonly #entries: Map<string, number>;
  readonly #file: number;
  readonly #lock: string;
  constructor(
    path: string,
    private readonly limit = EVALUATION_LIMIT,
  ) {
    mkdirSync(dirname(path), { recursive: true });
    this.#lock = `${path}.lock`;
    try {
      closeSync(openSync(this.#lock, "wx"));
    } catch {
      throw new LedgerError(
        `다른 평가가 실행 중입니다. 실행 중이 아니면 ${this.#lock} 파일을 지우세요.`,
      );
    }
    try {
      this.#entries = readLedger(path);
      this.#file = openSync(path, "a");
    } catch (error) {
      rmSync(this.#lock, { force: true });
      throw error;
    }
  }
  get total() {
    return totalOf(this.#entries);
  }
  canSpend(amount: number) {
    return this.total + amountOf(amount) <= this.limit;
  }
  #write(kind: "reserve" | "settle", id: string, amount: number) {
    writeSync(
      this.#file,
      `${JSON.stringify({ at: new Date().toISOString(), kind, id, amount })}\n`,
    );
    fsyncSync(this.#file);
    this.#entries.set(id, amount);
  }
  reserve(id: string, amount: number) {
    if (this.#entries.has(id)) throw new LedgerError("같은 호출을 두 번 적을 수 없습니다.");
    if (!this.canSpend(amount)) throw new LedgerError("평가 비용 한도를 넘어 멈췄습니다.");
    this.#write("reserve", id, amount);
  }
  settle(id: string, amount: number) {
    if (!this.#entries.has(id)) throw new LedgerError("적지 않은 호출은 정정할 수 없습니다.");
    this.#write("settle", id, amountOf(amount));
  }
  close() {
    closeSync(this.#file);
    rmSync(this.#lock, { force: true });
  }
}
