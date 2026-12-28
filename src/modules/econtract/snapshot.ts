import { isCalendarDate } from "@/lib/input";
import type { Base } from "./body";
import {
  type Clause,
  type Content,
  type Field,
  type Filled,
  fillable,
  isSoloKind,
  type Kind,
  missingFields,
  type SystemValues,
} from "./content";

import type { External } from "./external-party";
import { missingMarks, PAGES_CHECK, type Upload } from "./upload";

// 계약의 한 판에 저장하는 내용. 만들 때의 본문 전체를 담아 서식을 고쳐도 계약은 바뀌지 않는다.
export type Snapshot = Filled & {
  format: 2;
  kind: Kind;
  template: { id: string | null; name: string; revision: number };
  content: Content;
  // 이 계약에서 본문을 고쳤을 때만 있는 원래 서식의 조항(V4)
  base?: Base;
  system: SystemValues;
  // 외부인과의 계약일 때만 있다(W3).
  external?: External;
  // 올린 PDF로 맺는 계약일 때만 있다. 본문(content)은 비어 있다.
  upload?: Upload;
  capturedOn: string;
  // PR #62 형식에서 옮긴 계약. 조항 번호 없이 항목과 값만 보여 준다.
  legacy?: true;
};
// 회사의 상대방으로 서명할 사람
export const counterpartName = (snapshot: Snapshot) =>
  snapshot.external?.name ?? snapshot.system["직원 이름"];
const PERIOD_TOPICS: Partial<Record<Kind, string>> = {
  "fixed-term": "period",
  salary: "applied",
  executive: "term",
  freelance: "engagement",
  service: "engagement",
  "business-service": "engagement",
  "business-outsourcing": "engagement",
  "business-nda": "engagement",
};

function periodEndField(snapshot: Snapshot): Field | undefined {
  const topic = PERIOD_TOPICS[snapshot.kind];
  if (topic) {
    const clause = snapshot.content.clauses.find((c) => c.topic === topic);
    if (clause) {
      const names = new Set([...clause.text.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]));
      const inClause = snapshot.content.fields.find(
        (f) => f.type === "date" && Boolean(f.after) && names.has(f.name),
      );
      if (inClause) return inClause;
    }
  }
  return snapshot.content.fields.find((f) => f.type === "date" && Boolean(f.after));
}

// 끝나는 날이 있는 계약의 종료일(E1·E2). 정규직과 서약서·동의서·종료일이 없는 계약은 null이다.
export function contractEndDate(snapshot: Snapshot): string | null {
  if (snapshot.kind === "employment" || isSoloKind(snapshot.kind)) return null;
  if (snapshot.upload) {
    const end = snapshot.upload.expiresOn;
    return end && isCalendarDate(end) ? end : null;
  }
  const endField = periodEndField(snapshot);
  const value = endField ? snapshot.values[endField.name] : snapshot.values["계약 종료일"];
  return typeof value === "string" && isCalendarDate(value) ? value : null;
}
// 갱신 초안을 만들 때 비워 둘 계약 기간 칸(시작일·종료일, E6).
export function periodFieldNames(snapshot: Snapshot): string[] {
  const endField = periodEndField(snapshot);
  if (!endField) return [];
  return endField.after ? [endField.after, endField.name] : [endField.name];
}
// 요청하기 전에 채워야 할 것. 올린 계약은 서명 칸과 쪽 확인을 본다.
export const missingOf = (snapshot: Snapshot) => [
  ...missingFields(snapshot.content, snapshot, snapshot.kind),
  ...(snapshot.upload
    ? [...missingMarks(snapshot.upload.marks), ...(snapshot.confirmed ? [] : [PAGES_CHECK])]
    : []),
];
// PR #62의 형식. 항목 이름과 값만 있고 본문이 없다.
type Legacy = {
  format?: undefined;
  company: string;
  employee: { name: string; empNo: string; org: string | null; hireDate: string };
  capturedOn: string;
  terms: Record<string, string | number | boolean | null>;
};
const LEGACY: [key: string, name: string, over?: Partial<Field>][] = [
  ["employerRepresentative", "회사 대표자"],
  ["employerAddress", "회사 주소", { type: "long" }],
  ["employeeAddress", "직원 주소", { type: "long" }],
  ["startDate", "계약 시작일", { type: "date" }],
  [
    "endDate",
    "계약 종료일",
    {
      type: "date",
      after: "계약 시작일",
      hint: "기간의 정함이 없는 계약이면 이 초안을 취소하고 정규직 서식으로 새로 쓰세요.",
    },
  ],
  ["workplace", "근무 장소", { type: "long" }],
  ["duties", "담당 업무", { type: "long" }],
  ["workingHours", "소정근로시간", { type: "long" }],
  ["restHours", "휴게시간", { type: "long" }],
  ["holidays", "휴일", { type: "long" }],
  ["annualLeave", "연차유급휴가", { type: "long" }],
  ["monthlyWage", "월 임금", { type: "money" }],
  ["wageBreakdown", "임금 구성·계산 방법", { type: "long" }],
  ["paymentTerms", "임금 지급일·지급 방법", { type: "long" }],
];
// 예전 계약은 항목 이름과 값을 그대로 조항으로 옮긴다. 없던 문구를 더하지 않는다.
export function readSnapshot(stored: Snapshot | Legacy): Snapshot {
  if (stored.format === 2) return stored;
  const { terms, employee } = stored;
  const open = "기간의 정함 없음";
  const fields = LEGACY.map(
    ([key, name, over]): Field => ({
      name,
      type: "text",
      required: true,
      value: "",
      ...(key === "endDate" && terms.endDate === null ? { type: "choice", options: [open] } : over),
    }),
  );
  const clauses = ["회사명", "직원 이름", "입사일", ...LEGACY.map(([, name]) => name)].map(
    (name): Clause => ({ topic: null, title: name, text: `{${name}}` }),
  );
  const content = { clauses, fields };
  const values: Record<string, string> = Object.fromEntries(
    fillable(content).map((f) => [f.name, ""]),
  );
  for (const [key, name] of LEGACY)
    values[name] = terms[key] === null || terms[key] === undefined ? "" : String(terms[key]);
  if (terms.endDate === null) values["계약 종료일"] = open;
  return {
    format: 2,
    legacy: true,
    kind: "employment",
    template: { id: null, name: "근로계약서(예전 형식)", revision: 1 },
    content,
    system: {
      회사명: stored.company,
      "직원 이름": employee.name,
      사번: employee.empNo,
      소속: employee.org ?? "소속 없음",
      입사일: employee.hireDate,
      "회사 서명자": "",
    },
    capturedOn: stored.capturedOn,
    values,
    confirmed: terms.wageConfirmed === true,
  };
}
