// 이관 양식에서 조직을 고르는 이름(PRD 14.4-12 v1.14). 사람은 번호 대신 조직 이름을 고르고,
// 시스템 안은 ID로 관리한다. 템플릿의 숨긴 "고르는 이름" 열 수식과 검증이 같은 규칙을 쓴다.
// - 이름이 하나뿐이면 이름 그대로: "인사팀"
// - 같은 이름이 둘 이상이면 상위 조직 이름을 붙임: "영업본부 > 영업팀"
// - 과거 조직은 "[과거] 영업3팀", 과거 조직끼리 겹치면 "[과거] 영업3팀 (2016~2019)"

export const PATH_SEPARATOR = " > ";
export const PAST_MARK = "[과거] ";

// "영업본부 > 영업팀"에서 마지막 이름
export const lastName = (label: string) => label.split(">").at(-1)?.trim() ?? "";

// rows: 조직 이름과 상위 조직 칸(고른 이름). 상위가 비면 회사 직속
export function orgLabels(rows: { name: string; parent: string }[]): string[] {
  const count = new Map<string, number>();
  for (const r of rows) count.set(r.name, (count.get(r.name) ?? 0) + 1);
  return rows.map((r) =>
    (count.get(r.name) ?? 0) > 1 && r.parent
      ? `${lastName(r.parent)}${PATH_SEPARATOR}${r.name}`
      : r.name,
  );
}

// 과거 조직: 이름이 겹치면 신설·폐지 연도를 붙인다
export function pastOrgLabels(rows: { name: string; from: string | null; to: string | null }[]) {
  const count = new Map<string, number>();
  for (const r of rows) count.set(r.name, (count.get(r.name) ?? 0) + 1);
  return rows.map((r) =>
    (count.get(r.name) ?? 0) > 1
      ? `${PAST_MARK}${r.name} (${r.from?.slice(0, 4) ?? ""}~${r.to?.slice(0, 4) ?? ""})`
      : `${PAST_MARK}${r.name}`,
  );
}

// 엑셀 수식: 같은 행의 조직 이름(nameCol)·상위 조직(parentCol)으로 고르는 이름을 만든다
export function labelFormula(nameCol: string, parentCol: string, row: number, lastRow: number) {
  const name = `${nameCol}${row}`;
  const parent = `${parentCol}${row}`;
  const all = `$${nameCol}$2:$${nameCol}$${lastRow}`;
  const parentName = `TRIM(RIGHT(SUBSTITUTE(${parent},">",REPT(" ",100)),100))`;
  return `IF(${name}="","",IF(AND(COUNTIF(${all},${name})>1,${parent}<>""),${parentName}&"${PATH_SEPARATOR}"&${name},${name}))`;
}

// 엑셀 수식: 과거 조직 시트의 이름(nameCol)·신설일(fromCol)·폐지일(toCol)로 고르는 이름을 만든다
export function pastLabelFormula(
  nameCol: string,
  fromCol: string,
  toCol: string,
  row: number,
  lastRow: number,
) {
  const name = `${nameCol}${row}`;
  const all = `$${nameCol}$2:$${nameCol}$${lastRow}`;
  const year = (col: string) =>
    `IF(ISNUMBER(${col}${row}),TEXT(${col}${row},"yyyy"),LEFT(${col}${row},4))`;
  return `IF(${name}="","",IF(COUNTIF(${all},${name})>1,"${PAST_MARK}"&${name}&" ("&${year(fromCol)}&"~"&${year(toCol)}&")","${PAST_MARK}"&${name}))`;
}

// 드롭다운 범위: 값이 있는 칸까지만 가리켜 목록이 맨 위부터 열린다. 수식이 ""를 돌려주는 칸은 세지 않는다
export function filledRange(sheet: string, col: string, firstRow: number, lastRow: number) {
  const s = `'${sheet}'`;
  return `OFFSET(${s}!$${col}$${firstRow},0,0,MAX(1,COUNTIF(${s}!$${col}$${firstRow}:$${col}$${lastRow},"?*")),1)`;
}
