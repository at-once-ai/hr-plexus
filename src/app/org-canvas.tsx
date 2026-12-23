"use client";

import { useEffect, useRef, useState } from "react";
import type { Diagram } from "@/lib/org-diagram";
import { OrgDiagramSvg } from "./org-diagram-svg";

export function OrgCanvas({
  diagram,
  rootId,
  date,
  peopleOrgIds,
  view = "basic",
}: {
  diagram: Diagram;
  rootId: string;
  date: string;
  peopleOrgIds: string[];
  view?: "basic" | "people";
}) {
  const viewport = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [selectedId, setSelectedId] = useState(rootId);
  const [zoom, setZoom] = useState(1);
  const selected = diagram.boxes.find((box) => box.id === selectedId);
  const fit = () => {
    const node = viewport.current;
    if (!node) return;
    setZoom(
      Math.max(
        0.25,
        Math.min(
          1,
          (node.clientWidth - 48) / diagram.width,
          (node.clientHeight - 48) / diagram.height,
        ),
      ),
    );
    node.scrollTo(0, 0);
  };
  useEffect(() => {
    const node = viewport.current;
    if (node)
      setZoom(
        Math.max(
          0.25,
          Math.min(
            1,
            (node.clientWidth - 48) / diagram.width,
            (node.clientHeight - 48) / diagram.height,
          ),
        ),
      );
  }, [diagram.width, diagram.height]);
  return (
    <div className="org-canvas-layout">
      <section className="org-canvas-panel" aria-label="조직도 도식">
        <header className="org-canvas-toolbar">
          <strong>조직도 도식</strong>
          <div>
            <button
              type="button"
              className="secondary small"
              aria-label="조직도 축소"
              onClick={() => setZoom((z) => Math.max(0.25, z - 0.1))}
            >
              −
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="secondary small"
              aria-label="조직도 확대"
              onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}
            >
              +
            </button>
            <button type="button" className="secondary small" onClick={fit}>
              화면 맞춤
            </button>
          </div>
        </header>
        <section
          ref={viewport}
          className="org-canvas-viewport"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 가로·세로 도식을 키보드로 스크롤할 수 있어야 한다.
          tabIndex={0}
          aria-label="이동 가능한 조직도 캔버스"
          onPointerDown={(event) => {
            if (
              event.button !== 0 ||
              event.pointerType === "touch" ||
              (event.target instanceof Element && event.target.closest("g[data-org-id]"))
            )
              return;
            const node = event.currentTarget;
            drag.current = {
              x: event.clientX,
              y: event.clientY,
              left: node.scrollLeft,
              top: node.scrollTop,
            };
            node.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            event.currentTarget.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
            event.currentTarget.scrollTop = drag.current.top - (event.clientY - drag.current.y);
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
        >
          <div className="org-canvas-padding">
            <div
              className="org-canvas-stage"
              style={{ width: diagram.width * zoom, height: diagram.height * zoom }}
            >
              <OrgDiagramSvg
                diagram={diagram}
                label={`조직도, 기준일 ${date}`}
                selected={selectedId}
                select={setSelectedId}
              />
            </div>
          </div>
        </section>
        <footer className="org-canvas-footer">
          <span>배경을 드래그하거나 스크롤해 이동</span>
          <span>
            기준일 {date} · 조직 {diagram.boxes.length}개
          </span>
        </footer>
      </section>
      <aside className="panel org-canvas-inspector" aria-label="선택한 조직">
        <p className="workspace-kicker">선택한 조직</p>
        {selected && (
          <>
            <h2>{selected.name}</h2>
            <span className="badge">{selected.caption ?? "조직"}</span>
            <div className="org-inspector-lines">
              <p className="org-people-list">{selected.lines.join("\n")}</p>
            </div>
            {peopleOrgIds.includes(selected.id) && (
              <a
                className="btn secondary"
                href={`/hr/employees?${new URLSearchParams({ org: selected.id, date })}`}
              >
                소속 사원 보기 →
              </a>
            )}
            <a
              className="btn secondary"
              href={`/org-print?${new URLSearchParams({ root: selected.id, date, view })}`}
            >
              선택 조직 출력
            </a>
          </>
        )}
        <p className="hint">
          인원수는 모든 직원에게 공개됩니다. 이름·직책은 허용된 역할의 상세 버전에만 표시됩니다.
          출력 화면에서 범위와 표시 항목을 확인하세요.
        </p>
      </aside>
    </div>
  );
}
