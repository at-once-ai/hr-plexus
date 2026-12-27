import { type Content, fillable, type SystemValues } from "./content";

// 일괄 등록과 일괄 서명 화면이 함께 쓰는 형식. DB·키를 다루는 코드는 넣지 않는다.
export const BULK_MAX = 200;
export const BULK_FILE_MB = 2;
export type BulkProblem = { row: number | null; column: string | null; message: string };
export type BulkRow = {
  row: number;
  system: SystemValues;
  values: Record<string, string>;
  // 같은 종류의 초안이나 서명 대기 계약이 이미 있는지
  open: boolean;
};
export type BulkCheck =
  | { ok: false; problems: BulkProblem[] }
  // digest는 확인한 내용의 해시. 요청할 때 그대로 보내 내용이 달라졌는지 확인한다.
  | { ok: true; rows: BulkRow[]; digest: string };

// 사람마다 다른 인사 정보. 회사명과 회사 서명자는 묶음 안에서 같다.
export const PERSON_FIELDS = ["직원 이름", "사번", "소속", "입사일"] as const;
type Item = { system: SystemValues; values: Record<string, string> };
// 전원의 값이 같은 칸은 공통 본문에 채우고, 하나라도 다른 칸은 표에 모두 보여 준다(X16).
export function splitCommon(content: Content, items: Item[]) {
  const [first] = items;
  const same = (read: (item: Item) => string) => items.every((i) => read(i) === read(first));
  const varying = fillable(content).filter((f) => !same((i) => i.values[f.name] ?? ""));
  const names = new Set<string>([...PERSON_FIELDS, ...varying.map((f) => f.name)]);
  const all: Record<string, string> = { ...first?.system, ...first?.values };
  const shared = Object.fromEntries(
    Object.entries(all).map(([name, value]) => [
      name,
      names.has(name) ? `〔사람마다 다름: ${name}〕` : value,
    ]),
  );
  return { shared, varying };
}
