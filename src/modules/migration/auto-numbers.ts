import { autoCodeOf, autoEmpNos } from "@/modules/core-hr";
import type { CodeKind } from "./sheets";
import { type CodeRow, dateValue, type Row, text } from "./workbook";

// 엑셀 사번 칸 수식과 같은 규칙으로 빈 사번을 채운다(PRD 14.4-9 v1.17).
// 사번 = 입사연도 4자리 + (그 해에 이미 쓴 가장 큰 순번 + 이 시트에서 그 행까지 같은 입사연도인 행 수).
// 엑셀이 저장한 수식 결과가 있으면 그 값이 사번 칸에 들어 있어 그대로 쓰이고, 결과가 없는 파일(다른
// 프로그램으로 만든 파일)도 같은 값이 나온다. 채운 행 번호를 돌려준다.
export function fillEmpNos(rows: Row[], used: Iterable<string>) {
  const usedList = [...used];
  const offset = new Map<number, number>();
  const count = new Map<number, number>();
  const filled = new Set<number>();
  for (const r of rows) {
    const hire = dateValue(r.cells.입사일);
    if (!hire) continue;
    const year = Number(hire.slice(0, 4));
    if (!offset.has(year)) {
      // 그 해에 이미 쓴 가장 큰 순번(없으면 0)
      offset.set(year, Number(autoEmpNos(usedList, [year])[0].slice(4)) - 1);
    }
    const n = (count.get(year) ?? 0) + 1;
    count.set(year, n);
    if (text(r.cells.사번)) continue;
    r.cells.사번 = `${year}${String((offset.get(year) as number) + n).padStart(4, "0")}`;
    filled.add(r.row);
  }
  return filled;
}

// 그 해에 이미 쓴 가장 큰 순번(엑셀 템플릿의 "사번 기준" 시트에 넣는다)
export function empNoOffsets(used: Iterable<string>) {
  const offsets = new Map<number, number>();
  for (const empNo of used) {
    const m = /^(\d{4})(\d{4,})$/.exec(empNo);
    if (!m) continue;
    const year = Number(m[1]);
    offsets.set(year, Math.max(offsets.get(year) ?? 0, Number(m[2])));
  }
  return offsets;
}

// 코드표의 빈 코드를 채운다(PRD 14.4-7 v1.17): 이미 등록된 같은 이름이면 그 코드, 아니면 종류별 접두어 + 순번.
// 이름도 비어 있으면 그대로 둔다(필수값 오류). 채운 행 번호를 돌려준다.
export function fillCodes(
  rows: CodeRow[],
  existing: { kind: CodeKind; code: string; name: string }[],
) {
  const filled = new Set<number>();
  const kinds = new Set(rows.map((r) => r.kind));
  for (const kind of kinds) {
    const mine = rows.filter((r) => r.kind === kind);
    const known = existing.filter((e) => e.kind === kind);
    const blank = mine.filter((r) => !r.code && r.name);
    const fresh = blank.filter((r) => !known.some((e) => e.name === r.name));
    const auto = autoCodeOf(
      kind,
      [...known.map((e) => e.code), ...mine.map((r) => r.code)],
      fresh.length,
    );
    for (const r of blank) {
      r.code = known.find((e) => e.name === r.name)?.code ?? (auto.shift() as string);
      filled.add(r.row);
    }
  }
  return filled;
}
