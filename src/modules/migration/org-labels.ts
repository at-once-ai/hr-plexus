// 이관 양식에서 조직을 고르는 이름(PRD 14.4-12 v1.15). 사람은 조직을 회사 아래 전체 경로로 고르고,
// 옆 칸에 VLOOKUP으로 조직 코드(와 과거 이력은 현재/과거 구분)가 나타난다. 시스템 안은 코드·ID로 관리한다.
// 템플릿의 숨긴 열 수식과 서버 검증이 같은 규칙을 쓴다.
// - 현재 조직: "개발본부", "개발본부 > 기획팀"
// - 과거 조직: "[과거] 개발본부 > 모바일팀", 같은 경로가 둘이면 "[과거] 개발본부 > 모바일팀 (2010~2018)"

export const PATH_SEPARATOR = " > ";
export const PAST_MARK = "[과거] ";
// 코드 칸에 보이는 값: 조직 코드를 비운 조직, 목록에 없는 이름
export const AUTO_CODE = "자동 부여";
export const NOT_IN_LIST = "목록에 없음";
export const CURRENT = "현재";
export const PAST = "과거";

export const orgPath = (name: string, parent: string) =>
  parent ? `${parent}${PATH_SEPARATOR}${name}` : name;

const YEARS = /^(.*) \(\d{4}~\d{4}\)$/;

// 고르는 이름에서 [과거] 표시와 (연도)를 뗀 경로. 과거 조직의 상위 조직 경로를 만들 때 쓴다
export function plainPath(label: string) {
  const path = label.startsWith(PAST_MARK) ? label.slice(PAST_MARK.length) : label;
  return YEARS.exec(path)?.[1] ?? path;
}

// 과거 조직의 고르는 이름. 같은 경로가 둘 이상이면 신설·폐지 연도를 붙인다
export function pastOrgLabels(
  rows: { name: string; parent: string; from: string | null; to: string | null }[],
) {
  const paths = rows.map((r) => orgPath(r.name, plainPath(r.parent)));
  const count = new Map<string, number>();
  for (const p of paths) count.set(p, (count.get(p) ?? 0) + 1);
  return rows.map((r, i) =>
    (count.get(paths[i]) ?? 0) > 1
      ? `${PAST_MARK}${paths[i]} (${r.from?.slice(0, 4) ?? ""}~${r.to?.slice(0, 4) ?? ""})`
      : `${PAST_MARK}${paths[i]}`,
  );
}

// 엑셀 수식: 같은 행의 조직 이름·상위 조직(고른 경로)으로 경로를 만든다
export function pathFormula(nameCol: string, parentCol: string, row: number) {
  const name = `${nameCol}${row}`;
  const parent = `${parentCol}${row}`;
  return `IF(${name}="","",IF(${parent}="",${name},${parent}&"${PATH_SEPARATOR}"&${name}))`;
}

// 엑셀 수식: 과거 조직 경로. 상위 조직 칸에서 [과거] 표시와 (연도)를 뗀다
export function pastPathFormula(nameCol: string, parentCol: string, row: number) {
  const name = `${nameCol}${row}`;
  const p = `${parentCol}${row}`;
  const noMark = `IF(LEFT(${p},${PAST_MARK.length})="${PAST_MARK}",MID(${p},${PAST_MARK.length + 1},999),${p})`;
  const n = `LEN(${noMark})`;
  const plain = `IF(AND(${n}>12,MID(${noMark},${n}-11,2)=" (",MID(${noMark},${n}-6,1)="~",RIGHT(${noMark},1)=")"),LEFT(${noMark},${n}-12),${noMark})`;
  return `IF(${name}="","",IF(${p}="",${name},${plain}&"${PATH_SEPARATOR}"&${name}))`;
}

// 엑셀 수식: 과거 조직 고르는 이름. 같은 경로가 둘 이상이면 연도를 붙인다
export function pastLabelFormula(
  pathCol: string,
  fromCol: string,
  toCol: string,
  row: number,
  lastRow: number,
) {
  const path = `${pathCol}${row}`;
  const all = `$${pathCol}$2:$${pathCol}$${lastRow}`;
  const year = (col: string) =>
    `IF(ISNUMBER(${col}${row}),TEXT(${col}${row},"yyyy"),LEFT(${col}${row},4))`;
  return `IF(${path}="","","${PAST_MARK}"&${path}&IF(COUNTIF(${all},${path})>1," ("&${year(fromCol)}&"~"&${year(toCol)}&")",""))`;
}

// 엑셀 수식: 조직 코드 칸에 보일 값(비우면 "자동 부여")
export const codeShowFormula = (codeCol: string, labelCol: string, row: number) =>
  `IF(${labelCol}${row}="","",IF(${codeCol}${row}="","${AUTO_CODE}",${codeCol}${row}))`;

// 엑셀 수식: 고른 조직(ref)을 목록(table)에서 찾아 n번째 열 값을 보여준다
export const lookupFormula = (ref: string, table: string, n: number) =>
  `IF(${ref}="","",IFERROR(VLOOKUP(${ref},${table},${n},FALSE),"${NOT_IN_LIST}"))`;

// 드롭다운 범위: 값이 있는 칸까지만 가리켜 목록이 맨 위부터 열린다. 수식이 ""를 돌려주는 칸은 세지 않는다
export function filledRange(sheet: string, col: string, firstRow: number, lastRow: number) {
  const s = `'${sheet}'`;
  return `OFFSET(${s}!$${col}$${firstRow},0,0,MAX(1,COUNTIF(${s}!$${col}$${firstRow}:$${col}$${lastRow},"?*")),1)`;
}
