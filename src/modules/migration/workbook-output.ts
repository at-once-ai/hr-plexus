import type ExcelJS from "exceljs";
import { filledRange } from "./org-labels";

type ValidationModel = Record<string, ExcelJS.DataValidation>;
type ValidationSheet = ExcelJS.Worksheet & { dataValidations: { model: ValidationModel } };

// ExcelJS는 읽을 때 범위 드롭다운을 셀별 규칙으로 펼친다. 다시 저장할 때의 범위 탐색이
// 대량 입력 양식에서 느리므로 같은 객체의 연속된 세로 구간만 미리 묶는다.
// 상대 참조·다른 종류의 규칙은 범위 기준점이 바뀔 수 있어 건드리지 않는다.
function canGroup(rule: ExcelJS.DataValidation) {
  if (rule.type !== "list") return false;
  return (rule.formulae ?? []).every((formula: unknown) => {
    if (typeof formula !== "string") return false;
    if (/^"(?:[^"]|"")*"$/.test(formula)) return true;
    if (/^(?:'(?:[^']|'')+'!)?\$[A-Z]{1,3}\$[1-9]\d*(?::\$[A-Z]{1,3}\$[1-9]\d*)?$/i.test(formula)) {
      return true;
    }
    // 수식을 일반 해석하지 않는다. 앱의 filledRange가 만드는 절대 참조 OFFSET만 허용한다.
    const dynamic =
      /^OFFSET\('([^']+)'!\$([A-Z]{1,3})\$([1-9]\d*),0,0,MAX\(1,COUNTIF\('[^']+'!\$[A-Z]{1,3}\$[1-9]\d*:\$[A-Z]{1,3}\$([1-9]\d*),"\?\*"\)\),1\)$/.exec(
        formula,
      );
    return (
      !!dynamic &&
      formula === filledRange(dynamic[1], dynamic[2], Number(dynamic[3]), Number(dynamic[4]))
    );
  });
}

function groupValidations(ws: ExcelJS.Worksheet) {
  // dataValidations는 ExcelJS가 제공하지만 타입 정의에 빠져 있다(template.ts도 동일).
  const validations = (ws as ValidationSheet).dataValidations;
  const grouped: ValidationModel = {};
  type Run = { from: string; last: number; rule: ExcelJS.DataValidation };
  const runs = new Map<string, Run>();
  const groupable = new Map<ExcelJS.DataValidation, boolean>();
  const flush = (column: string) => {
    const run = runs.get(column);
    if (!run) return;
    const to = `${column}${run.last}`;
    grouped[run.from === to ? to : `${run.from}:${to}`] = run.rule;
    runs.delete(column);
  };
  // 읽은 순서의 연속 구간만 한 번 훑는다. 정렬하거나 셀 수만큼 임시 객체를 만들지 않는다.
  for (const address in validations.model) {
    if (!Object.hasOwn(validations.model, address)) continue;
    const match = /^([A-Z]{1,3})([1-9]\d*)$/.exec(address);
    // 이미 범위로 만든 양식이나 알 수 없는 주소는 원래 표현 그대로 둔다.
    if (!match) return;
    const [, column, number] = match;
    const row = Number(number);
    const rule = validations.model[address];
    if (!groupable.has(rule)) groupable.set(rule, canGroup(rule));
    const run = runs.get(column);
    if (groupable.get(rule) && run?.rule === rule && row === run.last + 1) {
      run.last = row;
    } else {
      flush(column);
      if (groupable.get(rule)) runs.set(column, { from: address, last: row, rule });
      else grouped[address] = rule;
    }
  }
  for (const column of runs.keys()) flush(column);
  validations.model = grouped;
}

// 파일을 쓰기 직전에만 호출한다. 범위로 묶인 규칙은 ExcelJS로 다시 읽으면 셀별로 돌아온다.
export async function writeWorkbook(wb: ExcelJS.Workbook) {
  wb.eachSheet(groupValidations);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
