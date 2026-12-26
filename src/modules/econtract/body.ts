import { type Clause, type Content, type Field, tokensOf } from "./content";

// 계약에서 본문을 고쳤을 때 원래 서식을 함께 남긴다(V4). 지금 본문과 같은 조항은 번호로만 적는다.
type Shape = Pick<Field, "name" | "type" | "required" | "options" | "after">;
export type Original = { clauses: Clause[]; fields: Shape[] };
export type Base = { clauses: (number | Clause)[]; fields: Shape[] };
export type Changes = {
  clauses: ("added" | "changed" | null)[];
  removed: string[];
  // 필수 조항에서 빼거나 이름을 바꾼 칸. 빠진 항목 점검에 나오지 않으므로 사람이 문구를 확인해야 한다.
  dropped: string[];
};

const same = (a: Clause, b: Clause) =>
  a.topic === b.topic && a.title === b.title && a.text === b.text;
const shape = ({ name, type, required, options, after }: Shape): Shape => ({
  name,
  type,
  required,
  ...(options && { options }),
  ...(after && { after }),
});
const sameShape = (a: Shape, b: Shape) => JSON.stringify(shape(a)) === JSON.stringify(shape(b));

// 달라진 것이 없으면 undefined
export function packBase(original: Original, content: Content): Base | undefined {
  const used = new Set<number>();
  const clauses = original.clauses.map((clause): number | Clause => {
    const at = content.clauses.findIndex((c, i) => !used.has(i) && same(c, clause));
    if (at < 0) return clause;
    used.add(at);
    return at;
  });
  const fields = original.fields.map(shape);
  const untouched =
    used.size === content.clauses.length &&
    used.size === original.clauses.length &&
    fields.length === content.fields.length &&
    fields.every((f) => content.fields.some((x) => sameShape(x, f)));
  return untouched ? undefined : { clauses, fields };
}
export const unpackBase = (content: Content, base?: Base): Original =>
  base
    ? {
        clauses: base.clauses.map((item) =>
          typeof item === "number" ? content.clauses[item] : item,
        ),
        fields: base.fields,
      }
    : content;

export function bodyChanges(content: Content, base?: Base): Changes | null {
  if (!base) return null;
  const kept = new Set(base.clauses.filter((item) => typeof item === "number"));
  const rest = base.clauses.filter((item) => typeof item !== "number");
  // 문구는 같아도 칸의 종류나 필수 여부, 선택 항목이 바뀌면 고친 조항이다.
  const reshaped = new Set(
    content.fields
      .filter((f) => base.fields.some((old) => old.name === f.name && !sameShape(old, f)))
      .map((f) => f.name),
  );
  const clauses = content.clauses.map((clause, i) => {
    if (kept.has(i))
      return tokensOf(clause.text).some((name) => reshaped.has(name)) ? "changed" : null;
    // 필수 조항은 종류로, 나머지는 제목으로 짝을 찾는다.
    const at = rest.findIndex((old) =>
      clause.topic ? old.topic === clause.topic : !old.topic && old.title === clause.title,
    );
    if (at < 0) return "added";
    rest.splice(at, 1);
    return "changed";
  });
  const dropped = unpackBase(content, base).clauses.flatMap((old) => {
    const now = old.topic && content.clauses.find((c) => c.topic === old.topic);
    if (!now) return [];
    const after = new Set(tokensOf(now.text));
    // 이름을 바꾼 것인지 뺀 것인지 짐작하지 않고 없어진 이름을 모두 알린다.
    return [...new Set(tokensOf(old.text))].filter(
      (name) => base.fields.some((f) => f.name === name) && !after.has(name),
    );
  });
  return { clauses, removed: rest.map((clause) => clause.title), dropped };
}
