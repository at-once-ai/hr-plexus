import { describe, expect, it } from "vitest";
import { BOX_W, type DiagramInput, fitText, layoutDiagram, trimDepth } from "./org-diagram";

// 1-2b 조직도 도식 배치

const node = (id: string, children: DiagramInput[] = []): DiagramInput => ({
  id,
  name: id,
  lines: ["조직장 홍길동", "5명"],
  children,
});

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("조직도 도식 배치", () => {
  const tree = node("회사", [
    node("영업본부", [node("영업1팀"), node("영업2팀")]),
    node("개발본부", [node("플랫폼팀"), node("서비스팀"), node("데이터팀")]),
    node("인사팀"),
  ]);

  it("모든 조직이 상자로 놓이고 서로 겹치지 않으며 그림 안에 들어간다", () => {
    const d = layoutDiagram(tree);
    expect(d.boxes).toHaveLength(9);
    for (let i = 0; i < d.boxes.length; i += 1) {
      const a = d.boxes[i];
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w).toBeLessThanOrEqual(d.width);
      expect(a.y + a.h).toBeLessThanOrEqual(d.height);
      for (let j = i + 1; j < d.boxes.length; j += 1) {
        expect(overlaps(a, d.boxes[j]), `${a.name} / ${d.boxes[j].name}`).toBe(false);
      }
    }
  });

  it("끝 조직만 가진 본부는 팀을 세로로 쌓고, 회사는 본부를 가로로 놓는다", () => {
    const d = layoutDiagram(tree);
    const at = (name: string) => d.boxes.find((b) => b.name === name);
    // 같은 본부의 팀은 x가 같고 아래로 쌓인다
    expect(at("영업1팀")?.x).toBe(at("영업2팀")?.x);
    expect(at("영업2팀")?.y).toBeGreaterThan(at("영업1팀")?.y ?? 0);
    // 본부들은 같은 높이에 가로로 놓인다
    expect(at("영업본부")?.y).toBe(at("개발본부")?.y);
    expect(at("개발본부")?.x).toBeGreaterThan(at("영업본부")?.x ?? 0);
    // 회사는 맨 위, 단계는 0
    expect(at("회사")?.y).toBeLessThan(at("영업본부")?.y ?? 0);
    expect(at("회사")?.level).toBe(0);
    expect(at("영업1팀")?.level).toBe(2);
  });

  it("표시 깊이로 자르면 그 아래 조직은 나오지 않는다", () => {
    const d = layoutDiagram(trimDepth(tree, 1));
    expect(d.boxes.map((b) => b.name).sort()).toEqual(
      ["개발본부", "영업본부", "인사팀", "회사"].sort(),
    );
    // 깊이 1이면 본부들이 끝 조직이 되어 회사 아래 세로로 쌓인다
    expect(d.width).toBeLessThanOrEqual(BOX_W + 18 + 32);
  });

  it("긴 이름은 잘라서 상자를 넘지 않는다", () => {
    expect(fitText("아주아주긴조직이름입니다정말로", 16)).toBe("아주아주긴조직이…");
    expect(fitText("영업1팀", 16)).toBe("영업1팀");
  });
});
