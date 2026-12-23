import type { Diagram } from "@/lib/org-diagram";

const rowsAt = (lines: string[], start: number, step: number) =>
  lines.map((text, offset) => ({ text, y: start + offset * step }));

// 화면과 출력에서 같은 글자/배치를 사용한다. 출력·PNG용 색은 SVG 속성으로 완결한다.
export function OrgDiagramSvg({
  diagram,
  label,
  id,
  selected,
  select,
}: {
  diagram: Diagram;
  label: string;
  id?: string;
  selected?: string;
  select?: (id: string) => void;
}) {
  return (
    <svg
      id={id}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${diagram.width} ${diagram.height}`}
      width={diagram.width}
      height={diagram.height}
      role={select ? "group" : "img"}
      aria-label={label}
      className="org-diagram"
      fontFamily="'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif"
    >
      <rect x={0} y={0} width={diagram.width} height={diagram.height} fill="#ffffff" />
      {diagram.edges.map((points) => (
        <polyline
          key={points.map((p) => p.join(",")).join(" ")}
          points={points.map((p) => p.join(",")).join(" ")}
          fill="none"
          stroke="#a0aa99"
          strokeWidth={1.5}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      {diagram.boxes.map((b) => {
        const root = b.level === 0;
        const content = (
          <>
            <title>{b.name}</title>
            <rect
              x={b.x}
              y={b.y}
              width={b.w}
              height={b.h}
              rx={11}
              fill={root ? "#191a23" : "#ffffff"}
              stroke={b.id === selected ? "#557735" : root ? "#191a23" : "#c4cebd"}
              strokeWidth={b.id === selected ? 2.5 : 1}
            />
            {!root && (
              <rect
                x={b.x + 13}
                y={b.y}
                width={b.w - 26}
                height={3}
                rx={1}
                fill={b.level === 1 ? "#b5ff60" : "#e5eadf"}
              />
            )}
            <text x={b.x + 16} y={b.y + 21} fontSize={10} fill={root ? "#c3c9bc" : "#62695e"}>
              {b.caption ?? (root ? "회사" : "조직")}
            </text>
            {rowsAt(b.titleLines, b.y + 44, 22).map((row) => (
              <text
                key={row.y}
                x={b.x + 16}
                y={row.y}
                fontSize={15}
                fontWeight={600}
                fill={root ? "#f4f5f1" : "#20231e"}
              >
                {row.text}
              </text>
            ))}
            {rowsAt(b.detailLines, b.y + 44 + Math.max(2, b.titleLines.length) * 22, 18).map(
              (row) => (
                <text
                  key={row.y}
                  x={b.x + 16}
                  y={row.y}
                  fontSize={11}
                  fill={root ? "#c3c9bc" : "#62695e"}
                >
                  {row.text}
                </text>
              ),
            )}
          </>
        );
        return select ? (
          // biome-ignore lint/a11y/useSemanticElements: SVG 안에는 HTML button을 배치할 수 없어 키보드 동작을 갖춘 SVG 그룹을 사용한다.
          <g
            key={b.id}
            data-org-id={b.id}
            role="button"
            tabIndex={0}
            aria-label={`${b.name} · ${b.lines.join(" · ")}`}
            aria-pressed={b.id === selected}
            onClick={() => select(b.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                select(b.id);
              }
            }}
          >
            {content}
          </g>
        ) : (
          <g key={b.id} data-org-id={b.id}>
            {content}
          </g>
        );
      })}
    </svg>
  );
}
