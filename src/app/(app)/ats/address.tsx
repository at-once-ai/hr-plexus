"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { type PortalPosting, portalHtml } from "../../portal-html";

const never = () => () => {};

// 공고 주소와 잡포털용 HTML(N14, P6, K4). 밖에서 볼 수 있는 공고에만 보인다.
export function PostingAddress({ portal }: { portal: PortalPosting }) {
  const origin = useSyncExternalStore(
    never,
    () => window.location.origin,
    () => "",
  );
  const input = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");
  const address = `${origin}${portal.path}`;
  const html = () => portalHtml(portal, window.location.origin);
  const copy = async (value: string, done: string, failed: () => string) => {
    try {
      await navigator.clipboard.writeText(value);
      setSaid(done);
    } catch {
      setSaid(failed());
    }
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob(
        [
          `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>공고</title></head><body>${html()}</body></html>`,
        ],
        { type: "text/html" },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${portal.content.title.replace(/[\\/:*?"<>|]/g, " ").trim()}.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setSaid("HTML 파일을 받았습니다. 열어서 모양을 확인해 보세요.");
  };
  return (
    <section className="posting-address" aria-label="공고 주소와 잡포털용 HTML">
      <label>
        공고 주소
        <input ref={input} type="text" readOnly value={address} />
      </label>
      <button
        type="button"
        className="secondary"
        onClick={() =>
          copy(address, "주소를 복사했습니다.", () => {
            input.current?.select();
            return "자동으로 복사하지 못했습니다. 선택된 주소를 직접 복사해 주세요.";
          })
        }
      >
        주소 복사
      </button>
      <div className="button-row">
        <button
          type="button"
          className="secondary"
          onClick={() =>
            copy(
              html(),
              "HTML을 복사했습니다. 사람인이나 잡코리아의 HTML 입력 칸에 붙여 넣으세요.",
              () => "자동으로 복사하지 못했습니다. HTML 파일로 받아 주세요.",
            )
          }
        >
          잡포털용 HTML 복사
        </button>
        <button type="button" className="secondary" onClick={download}>
          HTML 파일 받기
        </button>
      </div>
      <p className="field-help" role="status">
        {said}
      </p>
      <details>
        <summary>잡포털에 올리기 전에 알아 둘 점</summary>
        <ul>
          <li>공고를 고치면 잡포털에 올린 내용은 바뀌지 않습니다. 다시 복사해 붙여 넣어 주세요.</li>
          <li>
            접수를 마감하거나 마감일이 지나면 잡포털에 붙인 사진이 보이지 않습니다. 잡포털 공고도
            함께 마감해 주세요.
          </li>
          {origin.startsWith("https://") ? null : (
            <li>
              지금은 시험 주소라 잡포털에서 사진이 보이지 않습니다. 운영에 배포한 뒤 보입니다.
            </li>
          )}
        </ul>
      </details>
    </section>
  );
}
