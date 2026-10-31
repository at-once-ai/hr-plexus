import { autoEmpNosByDate } from "@/modules/core-hr";
import { pastOrgLabels } from "@/modules/migration/org-labels";
import type { HistoryData } from "./history-fixture";
import type { SampleData } from "./migration-fixture";

// 시연용 대량 이관 데이터(가상, 실제 개인정보 없음). 사용: npm run migration:demo
// - 표준 이관: 본부 5개 + 연구소 + 한시 TFT, 팀 22개(본부마다 "기획팀"이 있어 "본부 > 기획팀"으로 고름)
// - 과거 이력: 지금 조직의 신설·이름 변경, 없어진 조직 8개(같은 이름 "모바일팀" 2개, 지금 조직과 같은 이름 "기획팀"),
//   퇴사자, 재직자 전원의 입사·승진·직책·휴직 이력. 기준일 상태와 맞아 경고가 없다.

type Cell = string | number | Date | null;

const DIVISIONS: { name: string; unit: string; teams: string[] }[] = [
  { name: "경영지원본부", unit: "본부", teams: ["기획팀", "인사팀", "재무팀", "총무팀"] },
  { name: "영업본부", unit: "본부", teams: ["기획팀", "국내영업팀", "해외영업팀", "영업지원팀"] },
  { name: "마케팅본부", unit: "본부", teams: ["기획팀", "브랜드팀", "디지털마케팅팀"] },
  {
    name: "개발본부",
    unit: "본부",
    teams: ["기획팀", "플랫폼팀", "서비스개발팀", "품질팀", "데이터팀"],
  },
  { name: "생산본부", unit: "본부", teams: ["기획팀", "생산1팀", "생산2팀", "물류팀"] },
  { name: "연구소", unit: "실", teams: ["선행연구팀"] },
];
const TFT = "AI전환TFT";
const JOB_OF: Record<string, string> = {
  경영지원본부: "인사",
  영업본부: "영업",
  마케팅본부: "마케팅",
  개발본부: "소프트웨어 개발",
  생산본부: "생산",
  연구소: "소프트웨어 개발",
};
const SURNAMES = [
  "김",
  "이",
  "박",
  "최",
  "정",
  "강",
  "조",
  "윤",
  "장",
  "임",
  "한",
  "오",
  "서",
  "신",
  "권",
];
const GIVEN = [
  "민준",
  "서연",
  "도윤",
  "지우",
  "하준",
  "서윤",
  "시우",
  "하은",
  "주원",
  "지민",
  "예준",
  "수아",
];

// 팀의 고르는 이름: 회사 아래 전체 경로(PRD 14.4-12 v1.15)
const teamLabel = (division: string, team: string) => `${division} > ${team}`;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};

// 시연 사원의 이름(앞 180명은 겹치지 않음)
export const demoName = (i: number) =>
  `${SURNAMES[i % SURNAMES.length]}${GIVEN[Math.floor(i / SURNAMES.length) % GIVEN.length]}${i >= 180 ? i : ""}`;

// 시연 사원의 입사일(표준 이관 파일과 같은 규칙)
const demoHire = (i: number) => new Date(Date.UTC(2006 + (i % 20), i % 12, 1 + (i % 28)));

// 사번을 비운 시연 사원들이 받을 사번(입사연도 + 그 해 순번, 입사일 순서·같은 날은 행 순서)
export function demoEmpNos(n: number) {
  return autoEmpNosByDate(
    [],
    Array.from({ length: n }, (_, i) => demoHire(i).toISOString().slice(0, 10)),
  );
}

export function demoStandardData(n = 1000): SampleData {
  // 코드는 비워 자동 부여(UNT001·GRD001…), 사번도 비워 입사연도 + 순번으로 자동 생성(PRD v1.17)
  const codes: SampleData["codes"] = [
    ["조직 단위", "", "본부"],
    ["조직 단위", "", "실"],
    ["조직 단위", "", "팀"],
    ["직급", "", "사원"],
    ["직급", "", "대리"],
    ["직급", "", "과장"],
    ["직급", "", "차장"],
    ["직급", "", "부장"],
    ["직위", "", "매니저"],
    ["직위", "", "리드"],
    ["직책", "", "본부장", "예"],
    ["직책", "", "팀장", "예"],
    ["직책", "", "파트원", "아니오"],
    ["직무", "", "인사"],
    ["직무", "", "영업"],
    ["직무", "", "마케팅"],
    ["직무", "", "소프트웨어 개발"],
    ["직무", "", "생산"],
    ["고용형태", "", "정규직"],
    ["고용형태", "", "계약직"],
  ];
  const orgs: Cell[][] = [];
  for (const d of DIVISIONS) {
    orgs.push([d.name, null, d.unit, "정규", null]);
    for (const t of d.teams) orgs.push([t, d.name, "팀", "정규", null]);
  }
  orgs.push([TFT, null, null, "한시", "2027-06-30"]);

  // 본부장 6명 → 팀장(팀마다 1명) → 나머지 팀원
  const teams = DIVISIONS.flatMap((d) => d.teams.map((t) => ({ division: d.name, team: t })));
  const employees: Cell[][] = [];
  for (let i = 0; i < n; i++) {
    const head = i < DIVISIONS.length;
    const lead = !head && i < DIVISIONS.length + teams.length;
    const division = head
      ? DIVISIONS[i].name
      : teams[(i - DIVISIONS.length) % teams.length].division;
    const team = head ? null : teams[(i - DIVISIONS.length) % teams.length].team;
    const org = head ? division : teamLabel(division, team as string);
    const grade = head ? "부장" : lead ? "차장" : ["사원", "대리", "과장"][i % 3];
    const hire = demoHire(i);
    employees.push([
      null,
      demoName(i),
      hire,
      org,
      grade,
      head || lead ? "리드" : "매니저",
      head ? "본부장" : lead ? "팀장" : null,
      JOB_OF[division],
      i % 9 === 8 ? "계약직" : "정규직",
      i % 97 === 50 ? "휴직" : "재직",
      i % 97 === 50 ? "2027-03-01" : null,
    ]);
  }
  // TFT는 겸직으로만 운영(본부장들이 겸직)
  // 겸직 시트에서는 사원을 "사번 이름"으로 고른다(PRD v1.18)
  const concurrents: Cell[][] = DIVISIONS.slice(0, 4).map((_, i) => [
    `${demoEmpNos(n)[i]} ${employees[i][1]}`,
    TFT,
    i === 0 ? "팀장" : "파트원",
    "2027-06-30",
  ]);
  return { codes, orgs, employees, concurrents };
}

// 표준 이관 뒤 기준일 상태(이름 기준)
export type DemoBase = {
  baseDate: string;
  // 고르는 이름 → 이름·상위 조직 고르는 이름·조직 단위 이름
  orgs: { label: string; name: string; parent: string | null; unit: string | null }[];
  employees: {
    empNo: string;
    hireDate: string;
    status: "active" | "leave" | "terminated";
    org: string;
    grade: string | null;
    position: string | null;
    duty: string | null;
    job: string | null;
    type: string | null;
    concurrents: { org: string; duty: string | null }[];
  }[];
};

export function demoHistoryData(
  base: DemoBase,
  retireeCount = 200,
): HistoryData & { retireeRefs: string[] } {
  const lastDay = addDays(base.baseDate, -1);
  const codes: HistoryData["codes"] = [["직급", "G0", "주임", null, null, "2015-12-31"]];

  // 지금 조직은 2005년에 생겼고(TFT는 2025년), 국내영업팀은 2020년까지 "영업1팀"이었다
  const orgHistory: Cell[][] = base.orgs.map((o) => [
    o.name === TFT ? "2025-01-01" : "2005-01-01",
    o.label,
    "신설",
    o.name === "국내영업팀" ? "영업1팀" : o.name,
    o.parent,
    o.unit,
  ]);
  orgHistory.push(["2020-01-01", "영업본부 > 국내영업팀", "변경", "국내영업팀", null, null]);

  // 없어진 조직: 모바일팀은 두 번 있었고, 기획팀은 지금 조직과 이름이 같다
  const pastOrgs: Cell[][] = [
    ["해외사업팀", "2008-01-01", "2015-01-01", "영업본부", "팀"],
    ["모바일팀", "2010-03-01", "2018-01-01", "개발본부", "팀"],
    ["기획팀", "2006-01-01", "2012-01-01", "연구소", "팀"],
    ["전략실", "2007-01-01", "2016-01-01", null, "실"],
    ["전략기획팀", "2007-01-01", "2015-06-01", "[과거] 전략실", "팀"],
    ["모바일팀", "2019-01-01", "2023-01-01", "개발본부", "팀"],
    ["콜센터팀", "2011-01-01", "2020-01-01", "영업본부", "팀"],
    ["생산3팀", "2012-01-01", "2021-01-01", "생산본부", "팀"],
  ];
  const pastLabels = pastOrgLabels(
    pastOrgs.map((p) => ({
      name: p[0] as string,
      parent: (p[3] as string | null) ?? "",
      from: p[1] as string,
      to: p[2] as string,
    })),
  );

  // 퇴사자: 없어진 조직에서 일하다 그 조직이 없어지기 전에 퇴사(절반은 지금 조직으로 옮긴 뒤 퇴사)
  // 퇴사자 사번은 비워 자동 생성(입사연도 + 그 해 순번, 기존 사번 다음). 발령 이력에서는 "사번 이름"으로 고른다
  const retirees: Cell[][] = [];
  const appointments: Cell[][] = [];
  const retireeHire = (i: number) =>
    addDays(pastOrgs[i % pastOrgs.length][1] as string, 30 + (i % 200));
  const retireeNos = autoEmpNosByDate(
    base.employees.map((e) => e.empNo),
    Array.from({ length: retireeCount }, (_, i) => retireeHire(i)),
  );
  const retireeRefs: string[] = [];
  for (let i = 0; i < retireeCount; i++) {
    const p = i % pastOrgs.length;
    const [, , to, parent] = pastOrgs[p] as string[];
    const name = `${SURNAMES[i % SURNAMES.length]}퇴사${i + 1}`;
    const empNo = `${retireeNos[i]} ${name}`;
    retireeRefs.push(empNo);
    const hire = retireeHire(i);
    const close = to;
    const job =
      parent === "개발본부" || p === 2
        ? "소프트웨어 개발"
        : parent === "생산본부"
          ? "생산"
          : "영업";
    retirees.push([null, name, hire]);
    appointments.push([
      empNo,
      hire,
      "입사",
      pastLabels[p],
      i % 4 === 0 ? "주임" : "사원",
      "매니저",
      null,
      job,
      "정규직",
    ]);
    if (i % 2 === 0) {
      // 조직이 없어지기 전에 지금 조직으로 옮기고, 기준일 전에 퇴사
      appointments.push([
        empNo,
        addDays(close, -60),
        "발령",
        "개발본부 > 품질팀",
        null,
        null,
        null,
        null,
        null,
      ]);
      appointments.push([empNo, addDays(close, 300), "퇴사", null, null, null, null, null, null]);
    } else {
      appointments.push([empNo, addDays(close, -30), "퇴사", null, null, null, null, null, null]);
    }
  }
  // 주임(사용 종료 2015-12-31)은 2016년부터 쓸 수 없으므로 그 뒤 입사자는 사원으로
  for (const r of appointments) {
    if (r[4] === "주임" && String(r[1]) > "2015-12-31") r[4] = "사원";
  }

  // 재직자: 기준일 상태로 끝나게 입사·승진·직책·휴직 이력을 만든다
  const lower: Record<string, string> = { 대리: "사원", 과장: "대리", 차장: "과장", 부장: "차장" };
  for (const [i, e] of base.employees.entries()) {
    const promote = e.grade && lower[e.grade] && addDays(e.hireDate, 3 * 365) < lastDay;
    const dutyLater = e.duty && addDays(e.hireDate, 2 * 365) < lastDay;
    // 서비스개발팀 일부는 [과거] 개발본부 > 모바일팀(2019~2023)에서 옮겨 왔다
    const fromMobile =
      e.org === "개발본부 > 서비스개발팀" &&
      e.hireDate > "2019-01-31" &&
      e.hireDate < "2022-06-01" &&
      i % 2 === 0;
    appointments.push([
      e.empNo,
      e.hireDate,
      "입사",
      fromMobile ? "[과거] 개발본부 > 모바일팀 (2019~2023)" : e.org,
      promote ? lower[e.grade as string] : e.grade,
      e.position,
      dutyLater ? null : e.duty,
      e.job,
      e.type,
    ]);
    if (fromMobile) {
      appointments.push([e.empNo, "2022-12-01", "발령", e.org, null, null, null, null, null]);
    }
    if (dutyLater) {
      appointments.push([
        e.empNo,
        addDays(e.hireDate, 2 * 365),
        "발령",
        null,
        null,
        null,
        e.duty,
        null,
        null,
      ]);
    }
    if (promote) {
      appointments.push([
        e.empNo,
        addDays(e.hireDate, 3 * 365 + 7),
        "발령",
        null,
        e.grade,
        null,
        null,
        null,
        null,
      ]);
    }
    if (e.status === "leave") {
      const start = addDays(base.baseDate, -45);
      if (start > e.hireDate) {
        appointments.push([e.empNo, start, "휴직", null, null, null, null, null, null]);
      }
    }
  }
  const concurrents: Cell[][] = base.employees.flatMap((e) =>
    e.concurrents.map((c) => [e.empNo, c.org, c.duty, "2025-03-01", null]),
  );
  return { codes, pastOrgs, orgHistory, retirees, appointments, concurrents, retireeRefs };
}
