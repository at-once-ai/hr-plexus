import type { OrgNode } from "@/modules/core-hr";
import type { DiagramInput } from "./org-diagram";

export function diagramHeadcount(total: number | null, leave: number | null, limited: boolean) {
  if (limited || total === null) return "인원 비공개";
  return `${total}명${leave ? ` · 휴직 ${leave}` : ""}`;
}

// 전체 OrgNode를 클라이언트에 전달하지 않는다. 기존 출력의 더 엄격한 인원 공개 기준을 유지한다.
export function orgDiagramInput(node: OrgNode, showLeader = true, showCount = true): DiagramInput {
  const lines: string[] = [];
  if (showLeader) {
    const leader = node.leaders.length
      ? `조직장 ${node.leaders.map((l) => `${l.name}${l.concurrent ? "(겸직)" : ""}`).join(", ")}`
      : node.isRoot
        ? ""
        : "조직장 공석";
    if (leader) lines.push(leader);
  }
  if (showCount) lines.push(diagramHeadcount(node.totalHeadcount, node.leaveCount, node.limited));
  return {
    id: node.id,
    name: node.name,
    caption: node.isRoot ? "회사" : node.kind === "temporary" ? "한시 조직" : "조직",
    lines,
    children: node.children.map((child) => orgDiagramInput(child, showLeader, showCount)),
  };
}
