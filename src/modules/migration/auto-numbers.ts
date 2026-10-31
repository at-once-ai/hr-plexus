import { autoCodeOf, autoEmpNos } from "@/modules/core-hr";
import type { CodeKind } from "./sheets";
import { type CodeRow, dateValue, type Row, text } from "./workbook";

// 엑셀 사번 칸 수식과 같은 규칙으로 빈 사번을 채운다(PRD 14.4-9 v1.18).
// 사번 = 입사연도 4자리 + (그 해에 이미 쓴 가장 큰 순번 + 같은 해 행 중 입사일이 더 빠른 행 수
//        + 입사일이 같은 행 중 위쪽 행 수 + 1). 즉 같은 해 행을 입사일 순서(같은 날은 행 순서)로 줄 세운 순번.
// 엑셀이 저장한 수식 결과가 있으면 그 값이 사번 칸에 들어 있어 그대로 쓰이고, 결과가 없는 파일(다른
// 프로그램으로 만든 파일)도 같은 값이 나온다. 직접 적은 사번 행도 줄에 들어간다(수식과 같음). 채운 행 번호를 돌려준다.
export function fillEmpNos(rows: Row[], used: Iterable<string>) {
  const usedList = [...used];
  const filled = new Set<number>();
  const dated = rows.flatMap((r) => {
    const hire = dateValue(r.cells.입사일);
    return hire ? [{ r, hire, year: Number(hire.slice(0, 4)) }] : [];
  });
  for (const [year, list] of Map.groupBy(dated, (d) => d.year)) {
    // 그 해에 이미 쓴 가장 큰 순번(없으면 0)
    const offset = Number(autoEmpNos(usedList, [year])[0].slice(4)) - 1;
    list.sort((a, b) => (a.hire < b.hire ? -1 : a.hire > b.hire ? 1 : a.r.row - b.r.row));
    list.forEach((d, i) => {
      if (text(d.r.cells.사번)) return;
      d.r.cells.사번 = `${year}${String(offset + i + 1).padStart(4, "0")}`;
      filled.add(d.r.row);
    });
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

// "사번 이름"(예: 20260002 이영희)으로 고른 칸을 사번만 남기고, 확인할 이름을 돌려준다(PRD 14.4-12 v1.18).
// 사번만 적은 칸은 그대로 두고 이름 확인을 하지 않는다. "사번 이름"은 입력·확인용이며 저장하지 않는다.
export function splitPersons(rows: Row[]) {
  const names = new Map<number, string>();
  for (const r of rows) {
    const m = /^(\S+)\s+(.+)$/.exec(text(r.cells.사번));
    if (!m) continue;
    r.cells.사번 = m[1];
    names.set(r.row, m[2].trim());
  }
  return names;
}

// 고른 "사번 이름"의 이름이 그 사번 사원의 이름과 같은지. 다르면 오류 문구
export function personMismatch(
  empNo: string,
  written: string | undefined,
  actual: string | undefined,
) {
  if (!written || actual === undefined || written === actual) return null;
  return `사번 불일치: "${empNo}"의 이름은 ${actual}인데 "${written}"(으)로 적혀 있습니다. 사원 시트에 사원을 더해 자동 사번이 바뀌었을 수 있으니 드롭다운에서 다시 고르세요.`;
}
