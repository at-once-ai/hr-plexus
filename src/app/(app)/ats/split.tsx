"use client";

import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

// 지원서와 평가를 나란히 둔다(W5, W6). 좁은 화면에서는 한쪽씩 바꿔 보며,
// 감춘 쪽도 남겨 두어 쓰던 내용이 사라지지 않는다.
export function Split({
  left,
  right,
  names,
  follow,
}: {
  left: ReactNode;
  right: ReactNode;
  names: [string, string];
  // 화면을 내려도 따라오는 쪽
  follow: "left" | "right";
}) {
  const [shown, setShown] = useState<"left" | "right">("left");
  const pane = (side: "left" | "right", content: ReactNode, name: string) => (
    <section
      aria-label={name}
      className={follow === side ? "split-pane follow" : "split-pane"}
      data-off={shown === side ? undefined : ""}
    >
      {content}
    </section>
  );
  return (
    <div className="split-frame">
      {/* biome-ignore lint/a11y/useSemanticElements: 입력 묶음이 아니라 보기를 바꾸는 단추다 */}
      <div className="view-switch split-switch" role="group" aria-label="볼 내용">
        {(["left", "right"] as const).map((side, i) => (
          <button
            key={side}
            type="button"
            aria-pressed={shown === side}
            onClick={() => setShown(side)}
          >
            {names[i]}
          </button>
        ))}
      </div>
      <div className="split">
        {pane("left", left, names[0])}
        {pane("right", right, names[1])}
      </div>
    </div>
  );
}

export function Tabs({
  label,
  initial,
  tabs,
}: {
  label: string;
  // 지금 할 일이 있는 탭. 없으면 0
  initial: number;
  tabs: { label: string; content: ReactNode }[];
}) {
  const id = useId();
  const [active, setActive] = useState(initial);
  // 할 일이 생기면 그 탭으로 바꾼다. 일이 끝났다고 보던 탭을 바꾸지는 않는다.
  useEffect(() => {
    if (initial > 0) setActive(initial);
  }, [initial]);
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const to = {
      ArrowRight: (active + 1) % tabs.length,
      ArrowLeft: (active + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setActive(to);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div className="panel">
      <h2 className="visually-hidden">{label}</h2>
      <div ref={list} role="tablist" aria-label={label} className="pane-tabs">
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            type="button"
            role="tab"
            id={`${id}-tab${i}`}
            aria-controls={`${id}-panel${i}`}
            aria-selected={active === i}
            tabIndex={active === i ? 0 : -1}
            onClick={() => setActive(i)}
            onKeyDown={onKeyDown}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <div
          key={tab.label}
          role="tabpanel"
          id={`${id}-panel${i}`}
          aria-labelledby={`${id}-tab${i}`}
          hidden={active !== i}
        >
          {tab.content}
        </div>
      ))}
    </div>
  );
}
