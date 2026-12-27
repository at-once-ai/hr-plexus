"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  MARK_KINDS,
  type Mark,
  PAD,
  type Party,
  partyName,
  type Signature,
  strokePath,
  UNIT,
  type UploadPage,
} from "@/modules/econtract/client";

export const markStyle = ({ x, y, w, h }: Pick<Mark, "x" | "y" | "w" | "h">) => ({
  left: `${(x / UNIT) * 100}%`,
  top: `${(y / UNIT) * 100}%`,
  width: `${(w / UNIT) * 100}%`,
  height: `${(h / UNIT) * 100}%`,
});
export const markLabel = (mark: Pick<Mark, "party" | "kind">) =>
  `${partyName(mark.party, true)} ${MARK_KINDS[mark.kind]}`;
export type Signed = { party: Party; name: string; signature: Signature; on: string };

// 쪽의 아래 끝까지 화면에 보여야 본 것으로 친다. 브라우저가 미리 받아 둔 그림은 본 것이 아니다.
const SEEN = "contract-page-seen";
// 아직 보지 않은 쪽. 화면이 준비되기 전에는 null, 그림이 없는 계약에서는 빈 목록이다.
export function useUnseenPages() {
  const [left, setLeft] = useState<number[] | null>(null);
  useEffect(() => {
    const look = () =>
      setLeft(
        [...document.querySelectorAll<HTMLElement>("img[data-contract-page]:not([data-seen])")].map(
          (image) => Number(image.dataset.contractPage),
        ),
      );
    look();
    window.addEventListener(SEEN, look);
    return () => window.removeEventListener(SEEN, look);
  }, []);
  return left;
}

export function UploadPages({
  title,
  pages,
  src,
  children,
  viewer,
  marked = false,
}: {
  title: string;
  pages: UploadPage[];
  // 쪽 그림의 주소. 뒤에 쪽 번호를 붙인다.
  src: string;
  children: (page: number) => ReactNode;
  viewer?: string;
  // 빈 칸의 표시를 숨기는 선택을 보여 준다.
  marked?: boolean;
}) {
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState<number[]>([]);
  const [large, setLarge] = useState(false);
  const paper = useRef<HTMLElement>(null);
  const hashes = pages.map((p) => p.hash).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 파일이 바뀌면 새 그림을 다시 지켜본다.
  useEffect(() => {
    const watch = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        const image = target.parentElement?.querySelector("img");
        if (!isIntersecting || !image?.complete || !image.naturalWidth) continue;
        image.dataset.seen = "";
        watch.unobserve(target);
        window.dispatchEvent(new Event(SEEN));
      }
    });
    const ends = [...(paper.current?.querySelectorAll("figcaption") ?? [])];
    for (const end of ends) watch.observe(end);
    // 쪽이 보이는 동안 그림이 늦게 떴으면 다시 확인한다.
    const loaded = (event: Event) => {
      const end = (event.target as HTMLElement).closest("figure")?.querySelector("figcaption");
      if (!end) return;
      watch.unobserve(end);
      watch.observe(end);
    };
    const root = paper.current;
    root?.addEventListener("load", loaded, true);
    return () => {
      watch.disconnect();
      root?.removeEventListener("load", loaded, true);
    };
  }, [hashes]);
  return (
    <article
      ref={paper}
      className={`contract-paper upload-paper${large ? " large" : ""}${hidden ? " plain" : ""}`}
    >
      <h3>{title}</h3>
      <p className="hint">
        올린 PDF를 그림으로 바꾼 계약서입니다({pages.length}쪽). 화면낭독기는 내용을 읽을 수
        없습니다. 필요하면 계약 담당자에게 글자로 된 원본을 요청하세요.
      </p>
      <label className="contract-person">
        <input
          type="checkbox"
          checked={large}
          onChange={(event) => setLarge(event.target.checked)}
        />
        크게 보기 (옆으로 밀어 봅니다)
      </label>
      {marked && (
        <label className="contract-person">
          <input
            type="checkbox"
            checked={hidden}
            onChange={(event) => setHidden(event.target.checked)}
          />
          서명할 자리 표시 숨기기
        </label>
      )}
      {failed.length > 0 && (
        <p className="alert danger" role="alert">
          {failed.join(", ")}쪽을 불러오지 못했습니다. 화면을 새로고침하세요. 모든 쪽이 보여야
          다음으로 넘어갈 수 있습니다.
        </p>
      )}
      {pages.map((page, i) => (
        <figure key={page.hash + String(i)} className="upload-page">
          <div className="upload-scroll">
            <div
              className="upload-canvas"
              style={{ aspectRatio: `${page.width} / ${page.height}` }}
            >
              {/* 권한을 확인해 한 쪽씩 주는 그림이라 Next의 이미지 최적화를 거치지 않는다. */}
              {/* biome-ignore lint/performance/noImgElement: 위와 같다. */}
              <img
                data-contract-page={i + 1}
                // 파일을 바꾸면 주소도 바뀌어야 앞 그림을 다시 쓰지 않는다.
                src={`${src}&page=${i + 1}&v=${page.hash.slice(0, 16)}`}
                width={page.width}
                height={page.height}
                loading="lazy"
                decoding="async"
                draggable={false}
                alt={`계약서 ${i + 1}쪽 그림`}
                onError={() => setFailed((now) => [...new Set([...now, i + 1])])}
              />
              {children(i + 1)}
            </div>
          </div>
          <figcaption>
            {i + 1} / {pages.length}쪽
          </figcaption>
        </figure>
      ))}
      {viewer && <p className="contract-viewer">열람 {viewer}</p>}
    </article>
  );
}

// 받은 사람과 관리하는 사람이 보는 올린 계약서. 서명한 칸에는 서명을, 빈 칸에는 이름표를 보여 준다.
export function UploadPaper({
  marks,
  signed,
  mine,
  ...rest
}: {
  title: string;
  pages: UploadPage[];
  src: string;
  viewer?: string;
  marks: Mark[];
  signed: Signed[];
  // 지금 내가 서명할 칸
  mine?: Party;
}) {
  return (
    <UploadPages
      {...rest}
      marked={marks.some((mark) => !signed.some((s) => s.party === mark.party))}
    >
      {(page) =>
        marks
          .filter((mark) => mark.page === page)
          .map((mark, i) => {
            const by = signed.find((s) => s.party === mark.party);
            const key = `${mark.party}-${mark.kind}-${i}`;
            if (!by)
              return (
                <span
                  key={key}
                  className={`upload-mark${mark.party === mine ? " mine" : ""}`}
                  style={markStyle(mark)}
                >
                  {markLabel(mark)}
                </span>
              );
            if (mark.kind === "sign" && by.signature.type === "drawn")
              return (
                <svg
                  key={key}
                  className="upload-signed"
                  style={markStyle(mark)}
                  viewBox={`0 0 ${PAD.width} ${PAD.height}`}
                  preserveAspectRatio="xMinYMin meet"
                  role="img"
                  aria-label={`${by.name}의 서명`}
                >
                  <path d={strokePath(by.signature.strokes)} />
                </svg>
              );
            const text = mark.kind === "date" ? by.on : by.name;
            return (
              <svg
                key={key}
                className="upload-signed"
                style={markStyle(mark)}
                viewBox={`0 0 ${Math.max(1, text.length) * 100} 130`}
                preserveAspectRatio="xMinYMid meet"
                role="img"
                aria-label={text}
              >
                <text x="0" y="100" fontSize="100">
                  {text}
                </text>
              </svg>
            );
          })
      }
    </UploadPages>
  );
}
