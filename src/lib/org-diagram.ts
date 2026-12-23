// 조직도 도식 배치(PRD 14.7 1-2b). 화면·라이브러리와 관계없는 순수 계산이다.
// - 위에서 아래로 상자를 놓고 선으로 잇는다.
// - 자식이 모두 끝 조직(더 내려가지 않는 조직)이면 부모 아래에 세로로 쌓는다(가로로 너무 넓어지지 않게).
// - 그 밖에는 자식을 가로로 나란히 놓고 부모는 자식들 가운데 위에 둔다.

export type DiagramInput = {
  id: string;
  name: string;
  caption?: string;
  // 상자 둘째·셋째 줄(조직장, 인원 등). 비우면 줄이 줄어든다
  lines: string[];
  children: DiagramInput[];
};

export type PlacedBox = {
  id: string;
  name: string;
  lines: string[];
  level: number;
  x: number;
  y: number;
  w: number;
  h: number;
  caption?: string;
  titleLines: string[];
  detailLines: string[];
};

export type Diagram = {
  boxes: PlacedBox[];
  // 선: 꺾은선 점 목록
  edges: [number, number][][];
  width: number;
  height: number;
};

export const BOX_W = 240;
const GAP_X = 56;
const GAP_Y = 64;
const STACK_GAP = 18;
const STACK_INDENT = 18;
const MARGIN = 16;

// 한글/넓은 글자는 2단위로 보수적으로 감싼다. 말줄임으로 원문을 버리지 않는다.
export function wrapDiagramText(text: string, maxUnits: number): string[] {
  const lines: string[] = [];
  let current = "";
  let units = 0;
  for (const ch of text) {
    const width = (ch.codePointAt(0) ?? 0) <= 0xff && !/[MWmw@%ÆæŒœ]/.test(ch) ? 1 : 2;
    if (current && units + width > maxUnits) {
      lines.push(current);
      current = "";
      units = 0;
    }
    current += ch;
    units += width;
  }
  if (current) lines.push(current);
  return lines;
}

const textLines = (n: DiagramInput) => ({
  titleLines: wrapDiagramText(n.name, 26),
  detailLines: n.lines.flatMap((line) => wrapDiagramText(line, 34)),
});
const boxHeight = (n: DiagramInput) => {
  const { titleLines, detailLines } = textLines(n);
  return 48 + Math.max(2, titleLines.length) * 22 + Math.max(2, detailLines.length) * 18;
};

export function pngExportSize(width: number, height: number) {
  const w = width * 2;
  const h = height * 2;
  if (![w, h].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192) || w * h > 16_000_000)
    return null;
  return { width: w, height: h, scale: 2 };
}

// 표시 깊이로 자른 나무(깊이 0 = 시작 조직만)
export function trimDepth(node: DiagramInput, depth: number): DiagramInput {
  return {
    ...node,
    children: depth <= 0 ? [] : node.children.map((c) => trimDepth(c, depth - 1)),
  };
}

const stacks = (n: DiagramInput) =>
  n.children.length > 0 && n.children.every((c) => c.children.length === 0);

type Size = { w: number; h: number };

function measure(n: DiagramInput, memo: Map<DiagramInput, Size>): Size {
  const own = boxHeight(n);
  let size: Size;
  if (n.children.length === 0) {
    size = { w: BOX_W, h: own };
  } else if (stacks(n)) {
    const kids = n.children.reduce((sum, c) => sum + boxHeight(c) + STACK_GAP, 0);
    size = { w: BOX_W + STACK_INDENT, h: own + GAP_Y / 2 + kids };
  } else {
    const kids = n.children.map((c) => measure(c, memo));
    const w = kids.reduce((sum, k) => sum + k.w, 0) + GAP_X * (kids.length - 1);
    size = { w: Math.max(BOX_W, w), h: own + GAP_Y + Math.max(...kids.map((k) => k.h)) };
  }
  memo.set(n, size);
  return size;
}

export function layoutDiagram(root: DiagramInput): Diagram {
  const memo = new Map<DiagramInput, Size>();
  const total = measure(root, memo);
  const boxes: PlacedBox[] = [];
  const edges: [number, number][][] = [];

  // left: 이 나무가 차지하는 칸의 왼쪽 끝
  const place = (n: DiagramInput, left: number, top: number, level: number) => {
    const size = memo.get(n) as Size;
    const h = boxHeight(n);
    if (n.children.length === 0 || stacks(n)) {
      const x = stacks(n) ? left : left + (size.w - BOX_W) / 2;
      boxes.push({
        id: n.id,
        name: n.name,
        caption: n.caption,
        lines: n.lines,
        ...textLines(n),
        level,
        x,
        y: top,
        w: BOX_W,
        h,
      });
      if (stacks(n)) {
        // 부모 왼쪽 아래에서 내려가는 세로선, 자식마다 짧은 가로선
        const railX = x + STACK_INDENT / 2;
        let y = top + h + GAP_Y / 2;
        let lastMid = y;
        for (const c of n.children) {
          const ch = boxHeight(c);
          boxes.push({
            id: c.id,
            name: c.name,
            lines: c.lines,
            caption: c.caption,
            ...textLines(c),
            level: level + 1,
            x: x + STACK_INDENT,
            y,
            w: BOX_W,
            h: ch,
          });
          lastMid = y + ch / 2;
          edges.push([
            [railX, lastMid],
            [x + STACK_INDENT, lastMid],
          ]);
          y += ch + STACK_GAP;
        }
        edges.push([
          [railX, top + h],
          [railX, lastMid],
        ]);
      }
      return x + BOX_W / 2;
    }
    let cursor = left + (size.w - (memo.get(n) as Size).w) / 2;
    const childWidth =
      n.children.reduce((sum, c) => sum + (memo.get(c) as Size).w, 0) +
      GAP_X * (n.children.length - 1);
    cursor = left + (size.w - childWidth) / 2;
    const childTop = top + h + GAP_Y;
    const centers: number[] = [];
    for (const c of n.children) {
      centers.push(place(c, cursor, childTop, level + 1));
      cursor += (memo.get(c) as Size).w + GAP_X;
    }
    const cx = (centers[0] + centers[centers.length - 1]) / 2;
    boxes.push({
      id: n.id,
      name: n.name,
      lines: n.lines,
      caption: n.caption,
      ...textLines(n),
      level,
      x: cx - BOX_W / 2,
      y: top,
      w: BOX_W,
      h,
    });
    // 부모 아래 → 가운데 가로 막대 → 각 자식 위
    const barY = top + h + GAP_Y / 2;
    edges.push([
      [cx, top + h],
      [cx, barY],
    ]);
    if (centers.length > 1) {
      edges.push([
        [centers[0], barY],
        [centers[centers.length - 1], barY],
      ]);
    }
    for (const c of centers) {
      edges.push([
        [c, barY],
        [c, childTop],
      ]);
    }
    return cx;
  };

  place(root, MARGIN, MARGIN, 0);
  return { boxes, edges, width: total.w + MARGIN * 2, height: total.h + MARGIN * 2 };
}

// 상자 안 글자가 넘치지 않게 자른다(한글 한 글자 ≈ 영문 두 글자 폭으로 셈)
export function fitText(text: string, maxUnits: number) {
  let units = 0;
  let out = "";
  for (const ch of text) {
    const u = (ch.codePointAt(0) ?? 0) <= 0xff ? 1 : 2;
    if (units + u > maxUnits) return `${out}…`;
    units += u;
    out += ch;
  }
  return out;
}
