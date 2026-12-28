"use client";

import { useRouter } from "next/navigation";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import {
  BASE,
  type External,
  MARK_KINDS,
  MARK_MAX,
  type Mark,
  type MarkKind,
  missingMarks,
  type Party,
  parseExternal,
  parseMarks,
  partyName,
  UNIT,
  type Upload,
} from "@/modules/econtract/client";
import { useLeaveWarning, useTask } from "../client-task";
import { contractApi } from "./api";
import { BLANK_EXTERNAL, type ExternalDraft, ExternalForm } from "./external-form";
import { markLabel, markStyle, UploadPages, useUnseenPages } from "./upload-paper";
import { sendPdf } from "./upload-send";

type Row = Mark & { key: number };
const SIZE: Record<MarkKind, { w: number; ratio: number }> = {
  sign: { w: 2400, ratio: 0.45 },
  name: { w: 1500, ratio: 0.2 },
  date: { w: 1700, ratio: 0.17 },
};
const MIN = 200;
const clamp = (value: number, low: number, high: number) =>
  Math.round(Math.max(low, Math.min(high, value)));
const inside = <T extends Mark>(mark: T): T => {
  const w = clamp(mark.w, MIN, MARK_MAX.w);
  const h = clamp(mark.h, MIN, MARK_MAX.h);
  return { ...mark, w, h, x: clamp(mark.x, 0, UNIT - w), y: clamp(mark.y, 0, UNIT - h) };
};

// 올린 계약서에 칸을 놓고 모든 쪽을 확인한다(P5·P6). 마우스와 키보드로 모두 할 수 있다.
export function UploadEditor({
  id,
  revision,
  title: savedTitle,
  signerTitle: savedSignerTitle,
  signer,
  external: savedExternal,
  upload,
  confirmed: savedConfirmed,
}: {
  id: string;
  revision: number;
  title: string;
  signerTitle: string;
  signer: string;
  external: External;
  upload: Upload;
  confirmed: boolean;
}) {
  const router = useRouter();
  const { busy: running, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [title, setTitle] = useState(savedTitle);
  const [signerTitle, setSignerTitle] = useState(savedSignerTitle);
  const [expiresOn, setExpiresOn] = useState(upload.expiresOn ?? "");
  const [external, setExternal] = useState<ExternalDraft>({ ...BLANK_EXTERNAL, ...savedExternal });
  const [marks, setMarks] = useState<Row[]>(() => upload.marks.map((m, key) => ({ ...m, key })));
  const [tool, setTool] = useState<{ party: Party; kind: MarkKind }>({
    party: "company",
    kind: "sign",
  });
  const [at, setAt] = useState(upload.pages.length);
  const [news, setNews] = useState("");
  const unseen = useUnseenPages();
  const ready = unseen?.length === 0;
  const [confirmed, setConfirmed] = useState(savedConfirmed);
  const [dirty, setDirty] = useState(false);
  useLeaveWarning(dirty && !done);
  const drag = useRef<{
    key: number;
    mode: "move" | "size";
    x: number;
    y: number;
    from: Row;
  } | null>(null);
  const change = (next: (now: Row[]) => Row[]) => {
    setDirty(true);
    // 칸을 고치면 앞서 한 확인은 무효다.
    setConfirmed(false);
    setMarks(next);
  };
  const patch = (key: number, next: (mark: Row) => Row) =>
    change((now) => now.map((m) => (m.key === key ? inside(next(m)) : m)));
  const place = (page: number, x: number, y: number) => {
    const { w, ratio } = SIZE[tool.kind];
    const { width, height } = upload.pages[page - 1];
    const h = Math.round((w * ratio * width) / height);
    const key = Math.max(-1, ...marks.map((m) => m.key)) + 1;
    change((now) => [...now, inside({ key, page, ...tool, x: x - w / 2, y: y - h / 2, w, h })]);
    setNews(`${page}쪽에 ${markLabel(tool)} 칸을 놓았습니다. 화살표 키로 옮길 수 있습니다.`);
    requestAnimationFrame(() => document.getElementById(`mark-${key}`)?.focus());
  };
  const remove = (mark: Row) => {
    setNews(`${mark.page}쪽의 ${markLabel(mark)} 칸을 지웠습니다.`);
    change((now) => now.filter((m) => m.key !== mark.key));
    document.getElementById("mark-place")?.focus();
  };
  const press = (event: KeyboardEvent, mark: Row) => {
    const step = event.ctrlKey ? 20 : 100;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      return remove(mark);
    }
    const by = move[event.key];
    if (!by) return;
    event.preventDefault();
    patch(mark.key, (m) =>
      event.shiftKey
        ? { ...m, w: m.w + by[0], h: m.h + by[1] }
        : { ...m, x: m.x + by[0], y: m.y + by[1] },
    );
  };
  const start = (event: PointerEvent, from: Row, mode: "move" | "size") => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { key: from.key, mode, x: event.clientX, y: event.clientY, from };
  };
  const follow = (event: PointerEvent) => {
    const now = drag.current;
    const box = event.currentTarget.closest("[data-sheet]")?.getBoundingClientRect();
    if (!now || !box) return;
    const dx = ((event.clientX - now.x) / box.width) * UNIT;
    const dy = ((event.clientY - now.y) / box.height) * UNIT;
    if (Math.abs(dx) + Math.abs(dy) < 20) return;
    patch(now.key, () =>
      now.mode === "move"
        ? { ...now.from, x: now.from.x + dx, y: now.from.y + dy }
        : { ...now.from, w: now.from.w + dx, h: now.from.h + dy },
    );
  };
  const stop = () => {
    drag.current = null;
  };

  let externalProblem = "";
  try {
    parseExternal(external);
  } catch (error) {
    externalProblem = error instanceof Error ? error.message : "상대방 정보를 확인하세요.";
  }
  let markProblem = "";
  try {
    parseMarks(marks, upload.pages.length);
  } catch (error) {
    markProblem = error instanceof Error ? error.message : "칸의 위치를 확인하세요.";
  }
  const infoProblem = !title.trim()
    ? "계약 이름을 적으세요."
    : externalProblem && `상대방 정보를 확인하세요. ${externalProblem}`;
  const problem = markProblem || infoProblem;
  const left = [
    !signerTitle.trim() && "회사 서명자 직함",
    ...missingMarks(marks),
    !confirmed && "모든 쪽 확인",
  ].filter(Boolean);
  const common = { title, signerTitle, external, expiresOn };
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      setDirty(true);
      set(value);
    };
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>서명 칸 놓기</h2>
          <p className="muted">
            {savedTitle} · {upload.pages.length}쪽 · 회사 서명자 {signer}
          </p>
        </div>
        <a href={`${BASE.business}/${id}`}>계약 보기</a>
      </div>
      {upload.omitted && upload.omitted.length > 0 && (
        <section className="alert warning" aria-labelledby="omitted-title">
          <h3 id="omitted-title">원본에는 있지만 빠진 것이 있습니다</h3>
          <ul>
            {upload.omitted.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
          <p>계약에 필요한 내용이면 원본에서 본문에 넣어 다시 저장한 뒤 파일을 바꾸세요.</p>
        </section>
      )}
      <div className="contract-split">
        <div className="contract-form">
          <section className="panel" aria-labelledby="tool-title">
            <h3 id="tool-title">1. 칸 고르고 놓기</h3>
            <p className="muted">
              칸을 고른 뒤 계약서의 자리를 누르세요. 놓은 칸은 끌어서 옮기고 오른쪽 아래를 끌어
              크기를 바꿉니다. 회사와 상대방의 서명 칸은 꼭 있어야 합니다.
            </p>
            {(["company", "employee"] as const).map((party) => (
              <fieldset key={party} className="mark-tools">
                <legend>{partyName(party, true)}</legend>
                {Object.entries(MARK_KINDS).map(([kind, label]) => (
                  <label key={kind} className="contract-person">
                    <input
                      type="radio"
                      name="mark-tool"
                      checked={tool.party === party && tool.kind === kind}
                      onChange={() => setTool({ party, kind: kind as MarkKind })}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
            ))}
            <p className="hint">이름과 서명한 날은 서명할 때 자동으로 들어갑니다.</p>
            <div className="contract-search">
              <label className="field">
                쪽
                <input
                  type="number"
                  min={1}
                  max={upload.pages.length}
                  value={at}
                  onChange={(event) =>
                    setAt(clamp(Number(event.target.value) || 1, 1, upload.pages.length))
                  }
                />
              </label>
              <button
                id="mark-place"
                type="button"
                className="secondary"
                onClick={() => place(at, UNIT / 2, UNIT / 2)}
              >
                쪽 가운데에 놓기
              </button>
            </div>
            <p className="hint">
              키보드: 칸에서 화살표로 옮기고, Shift+화살표로 크기를 바꾸고, Delete로 지웁니다.
              Ctrl을 함께 누르면 조금씩 움직입니다.
            </p>
            <p role="status">{news}</p>
            {marks.length > 0 && (
              <ul className="mark-list">
                {marks.map((mark) => (
                  <li key={mark.key}>
                    {mark.page}쪽 · {markLabel(mark)}{" "}
                    <button
                      type="button"
                      className="secondary small"
                      aria-label={`${mark.page}쪽 ${markLabel(mark)} 칸 지우기`}
                      onClick={() => remove(mark)}
                    >
                      지우기
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="panel" aria-labelledby="info-title">
            <h3 id="info-title">2. 계약 정보</h3>
            <div className="field">
              <label htmlFor="edit-title">계약 이름</label>
              <input
                id="edit-title"
                value={title}
                maxLength={60}
                autoComplete="off"
                onChange={(event) => edit(setTitle)(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-signer-title">회사 서명자 직함</label>
              <input
                id="edit-signer-title"
                value={signerTitle}
                maxLength={200}
                autoComplete="off"
                onChange={(event) => edit(setSignerTitle)(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-expires-on">계약 종료일 (선택)</label>
              <input
                id="edit-expires-on"
                type="date"
                value={expiresOn}
                onChange={(event) => edit(setExpiresOn)(event.target.value)}
              />
              <p className="hint">
                적어 두면 끝나기 60일 전부터 ‘곧 끝나는 계약’에 표시됩니다. 비워 두면 만료 알림을
                보내지 않습니다.
              </p>
            </div>
          </section>
          <ExternalForm personOnly={false} value={external} onChange={edit(setExternal)} />
          <details className="workspace-help">
            <summary>다른 PDF로 바꾸기</summary>
            <p>
              내용이 틀렸으면 고친 PDF를 올리세요. 새 판이 되고, 놓은 칸과 쪽 확인은 처음부터 다시
              합니다.
            </p>
            <form
              method="post"
              className="form"
              onSubmit={(event) => {
                event.preventDefault();
                const file = new FormData(event.currentTarget).get("pdf");
                void run(async () => {
                  if (!(file instanceof File) || !file.size)
                    throw new Error("PDF 파일을 고르세요.");
                  if (infoProblem) throw new Error(infoProblem);
                  const next = await sendPdf(file, { id, expectedRevision: revision, ...common });
                  setDone(true);
                  router.push(`${BASE.business}/${id}/edit?v=${next.revision}`);
                });
              }}
            >
              <div className="field">
                <label htmlFor="replace-pdf">새 계약서 PDF</label>
                <input
                  id="replace-pdf"
                  name="pdf"
                  type="file"
                  accept=".pdf,application/pdf"
                  required
                />
              </div>
              <button type="submit" className="secondary" disabled={busy}>
                파일 바꾸기
              </button>
            </form>
          </details>
          <section className="panel" aria-labelledby="save-title">
            <h3 id="save-title">3. 확인하고 저장</h3>
            <label className="consent">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={!ready}
                onChange={(event) => {
                  setDirty(true);
                  setConfirmed(event.target.checked);
                }}
              />
              {upload.pages.length}쪽을 모두 원본과 비교했고, 빠지거나 깨진 내용이 없으며 칸의
              위치가 맞는 것을 확인했습니다.
            </label>
            {unseen && !ready && (
              <p className="hint">
                아직 보지 않은 쪽: {unseen.join(", ")}쪽. 모두 보면 확인할 수 있습니다.
              </p>
            )}
            {left.length > 0 && <p id="left-note">요청하기 전에 할 일: {left.join(", ")}</p>}
            {problem && <p>{problem}</p>}
            <button
              type="button"
              disabled={busy || Boolean(problem)}
              aria-describedby={left.length ? "left-note" : undefined}
              onClick={() =>
                void run(async () => {
                  await contractApi("revise-upload", {
                    id,
                    expectedRevision: revision,
                    ...common,
                    marks: marks.map(({ key: _, ...mark }) => mark),
                    confirmed,
                  });
                  setDone(true);
                  router.push(`${BASE.business}/${id}`);
                })
              }
            >
              저장
            </button>
            {notice}
          </section>
        </div>
        <UploadPages title={savedTitle} pages={upload.pages} src={`/api/econtract/page?id=${id}`}>
          {(page) => (
            // 키보드로는 '쪽 가운데에 놓기'와 화살표를 쓴다.
            <div
              className="upload-sheet"
              data-sheet={page}
              onPointerDown={(event) => {
                if (event.button !== 0 || event.target !== event.currentTarget) return;
                // 놓은 칸에 초점을 주므로 기본 동작이 초점을 빼앗지 않게 한다.
                event.preventDefault();
                const box = event.currentTarget.getBoundingClientRect();
                place(
                  page,
                  ((event.clientX - box.left) / box.width) * UNIT,
                  ((event.clientY - box.top) / box.height) * UNIT,
                );
              }}
            >
              {marks
                .filter((mark) => mark.page === page)
                .map((mark) => (
                  <button
                    key={mark.key}
                    id={`mark-${mark.key}`}
                    type="button"
                    className={`upload-mark editable ${mark.party}`}
                    style={markStyle(mark)}
                    aria-label={`${page}쪽 ${markLabel(mark)} 칸. 화살표로 이동, Shift+화살표로 크기, Delete로 지우기`}
                    onKeyDown={(event) => press(event, mark)}
                    onPointerDown={(event) => start(event, mark, "move")}
                    onPointerMove={follow}
                    onPointerUp={stop}
                    onPointerCancel={stop}
                  >
                    {markLabel(mark)}
                    <span
                      className="upload-resize"
                      onPointerDown={(event) => start(event, mark, "size")}
                      onPointerMove={(event) => {
                        event.stopPropagation();
                        follow(event);
                      }}
                      onPointerUp={stop}
                      onPointerCancel={stop}
                    />
                  </button>
                ))}
            </div>
          )}
        </UploadPages>
      </div>
    </>
  );
}
