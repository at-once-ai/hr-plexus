import { describe, expect, it } from "vitest";
import type { OrgDisplayNode, OrgNode } from "@/modules/core-hr";
import { layoutDiagram } from "./org-diagram";
import { diagramHeadcount, orgDiagramInput, orgDisplayInput } from "./org-diagram-view";

function fixture(overrides: Partial<OrgNode> = {}): OrgNode {
  return {
    id: "org",
    code: "ORG001",
    name: "기술연구본부",
    isRoot: false,
    unit: null,
    kind: "regular",
    parentId: null,
    leaders: [{ employeeId: "PRIVATE_LEADER_ID", name: "허용 조직장", concurrent: true }],
    leaderVacant: false,
    limited: false,
    headcount: 7,
    leaveCount: 1,
    totalHeadcount: 15,
    members: [],
    concurrentMembers: [
      { employeeId: "PRIVATE_CONCURRENT_ID", name: "PRIVATE_CONCURRENT_NAME", duty: null },
    ],
    children: [],
    ...overrides,
  };
}

describe("새 조직도 버전별 표시", () => {
  const basic: OrgDisplayNode = {
    id: "org",
    code: "ORG",
    name: "합성 조직",
    isRoot: false,
    kind: "regular",
    unit: null,
    headcount: 3,
    totalHeadcount: 7,
    people: null,
    children: [],
  };
  it("기본에는 공개된 주 소속·합계만 넣고 인원비공개나 휴직을 붙이지 않는다", () => {
    expect(orgDisplayInput(basic).lines).toEqual(["소속 3명 · 하위 포함 7명"]);
    expect(orgDisplayInput({ ...basic, isRoot: true }).lines).toEqual(["전체 7명"]);
  });
  it("상세 이름·직책·겸직은 원문 보존하고 조직장구분/인원수 숨김은 별도 적용한다", () => {
    const node = {
      ...basic,
      people: [
        { name: "긴 이름".repeat(12), duty: "팀장", concurrent: true, leader: true },
        { name: "<script>합성</script>", duty: null, concurrent: false, leader: false },
      ],
    };
    const input = orgDisplayInput(node, false, false);
    expect(input.lines).toHaveLength(2);
    expect(input.lines[0]).toContain("팀장 (겸직)");
    expect(input.lines[0]).not.toContain("조직장");
    expect(input.lines[1]).toContain("직책 미지정");
    expect(layoutDiagram(input).boxes[0].detailLines.join("")).toBe(input.lines.join(""));
  });
});

describe("조직도 최소 표시 투영", () => {
  it("허용된 표시 줄만 전달하고 사원목록·조직장 식별자를 버린다", () => {
    const input = orgDiagramInput(fixture());
    expect(Object.keys(input).sort()).toEqual(["caption", "children", "id", "lines", "name"]);
    expect(input.lines).toEqual(["조직장 허용 조직장(겸직)", "15명 · 휴직 1"]);
    expect(JSON.stringify(input)).not.toContain("PRIVATE_");
    expect(JSON.stringify(input)).not.toContain("members");
  });
  it.each([true, false])("권한 밖 %s 는 기존 출력과 동일하게 인원을 숨긴다", (limited) => {
    expect(orgDiagramInput(fixture({ limited })).lines).toContain(
      limited ? "인원 비공개" : "15명 · 휴직 1",
    );
    if (limited)
      expect(JSON.stringify(orgDiagramInput(fixture({ limited })))).not.toContain("15명");
  });
  it("하위합계가 비공개인 부모는 하위 인원으로 보완하지 않는다", () => {
    const input = orgDiagramInput(
      fixture({ totalHeadcount: null, children: [fixture({ id: "child", totalHeadcount: 3 })] }),
    );
    expect(input.lines).toContain("인원 비공개");
    expect(input.children[0].lines).toContain("3명 · 휴직 1");
  });
  it("표시옵션은 하위 조직까지 적용하며 이름과 구조는 보존한다", () => {
    const input = orgDiagramInput(fixture({ children: [fixture({ id: "child" })] }), false, false);
    expect(input.lines).toEqual([]);
    expect(input.children[0].lines).toEqual([]);
    expect(input.children[0].name).toBe("기술연구본부");
  });
  it("공석·한시 조직을 표시하고 회사에 가짜 공석을 만들지 않는다", () => {
    expect(orgDiagramInput(fixture({ kind: "temporary", leaders: [] })).caption).toBe("한시 조직");
    expect(orgDiagramInput(fixture({ leaders: [] })).lines[0]).toBe("조직장 공석");
    expect(orgDiagramInput(fixture({ isRoot: true, leaders: [] }), true, false).lines).toEqual([]);
  });
  it("휴직 인원 비공개는 0으로 보완하지 않는다", () => {
    expect(diagramHeadcount(15, null, true)).toBe("인원 비공개");
    expect(diagramHeadcount(null, null, false)).toBe("인원 비공개");
  });
});
