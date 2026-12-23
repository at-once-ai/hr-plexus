import { describe, expect, it } from "vitest";
import {
  BOX_W,
  type DiagramInput,
  fitText,
  layoutDiagram,
  pngExportSize,
  trimDepth,
  wrapDiagramText,
} from "./org-diagram";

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
  it("새 렌더러는 긴 조직명·여러 조직장 원문을 줄바꿈하며 버리지 않는다", () => {
    const name = "플랫폼·서비스 개발 및 글로벌 운영지원 조직";
    const leader = "조직장 합성 담당자 A(겸직), 합성 담당자 B, 합성 담당자 C";
    const diagram = layoutDiagram({
      ...node("long", [node("child")]),
      name,
      lines: [leader, "인원 비공개"],
    });
    const box = diagram.boxes.find((b) => b.id === "long");
    expect(box?.titleLines.join("")).toBe(name);
    expect(box?.detailLines.join("")).toBe(`${leader}인원 비공개`);
    expect(box?.titleLines.length).toBeGreaterThan(1);
    expect(box?.h).toBeGreaterThan(128);
    expect(JSON.stringify(box)).not.toContain("…");
  });
  it("반복 문자·이모지·공백도 누락 없이 보존한다", () => {
    for (const text of ["반복".repeat(50), "A B C  D", "개발😀팀 지원", "<script>&문자"]) {
      expect(wrapDiagramText(text, 26).join("")).toBe(text);
    }
  });
  it("폭이 넓은 영문자를 일반 영문 두 글자 폭으로 보수적으로 감싼다", () => {
    for (const ch of ["W", "M", "w", "m", "@", "%"]) {
      const lines = wrapDiagramText(ch.repeat(26), 26);
      expect(lines).toEqual([ch.repeat(13), ch.repeat(13)]);
      expect(lines.join("")).toBe(ch.repeat(26));
    }
  });
  it("큰 합성 조직과 다양한 긴 이름에서도 상자가 겹치거나 화면 밖으로 나가지 않는다", () => {
    const d = layoutDiagram(
      node(
        "root",
        Array.from({ length: 8 }, (_, i) => ({
          ...node(
            `branch-${i}`,
            Array.from({ length: 12 }, (_, j) => ({
              ...node(`child-${i}-${j}`),
              name: "긴 조직명 ".repeat((j % 5) + 1),
            })),
          ),
          name: "합성본부".repeat(i + 1),
        })),
      ),
    );
    expect(d.boxes).toHaveLength(105);
    for (let i = 0; i < d.boxes.length; i++) {
      const a = d.boxes[i];
      expect(a.x + a.w).toBeLessThanOrEqual(d.width);
      expect(a.y + a.h).toBeLessThanOrEqual(d.height);
      for (let j = i + 1; j < d.boxes.length; j++) expect(overlaps(a, d.boxes[j])).toBe(false);
    }
  });
  it.each([
    [0, 10],
    [-1, 10],
    [Number.NaN, 10],
    [Number.POSITIVE_INFINITY, 10],
    [4097, 1],
    [2001, 2000],
  ])("PNG 비정상/초과크기 %s×%s 는 할당 전에 거부한다", (width, height) => {
    expect(pngExportSize(width, height)).toBeNull();
  });
  it("PNG 2배 해상도와 1600만 픽셀 경계는 정확히 계산한다", () => {
    expect(pngExportSize(1000, 700)).toEqual({ width: 2000, height: 1400, scale: 2 });
    expect(pngExportSize(2000, 2000)).toEqual({ width: 4000, height: 4000, scale: 2 });
  });
});
