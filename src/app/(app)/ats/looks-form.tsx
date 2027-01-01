"use client";

import { useRouter } from "next/navigation";
import {
  type ChangeEvent,
  type ComponentProps,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  BRAND_COLORS,
  COVER_PRESETS,
  DEFAULT_COLOR,
  onBrand,
  PICTURE,
  WORKPLACE,
} from "@/modules/ats/client";
import { BrandScope } from "../../career-brand";
import { CareerHead, CareerView, CoverArt } from "../../career-view";
import { ApiFailure, useTask } from "../client-task";
import { brandAction, coverAction, removeLogoAction } from "./actions";
import { Result, useAtsForm } from "./forms";

const TYPES = PICTURE.types.split(",");

async function upload(kind: "cover" | "logo", id: string, version: number, file: File) {
  const body = new FormData();
  body.set("file", file);
  let response: Response;
  let data: { error?: unknown };
  try {
    response = await fetch("/api/ats/picture", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-Ats-Kind": kind, "X-Ats-Id": id, "X-Ats-Version": String(version) },
      body,
    });
    data = await response.json();
  } catch {
    throw new Error("연결이 끊겨 결과를 확인하지 못했습니다. 새로 고쳐 확인해 주세요.");
  }
  if (!response.ok) {
    throw new ApiFailure(
      typeof data.error === "string" ? data.error : "사진을 저장하지 못했습니다.",
      response.status,
    );
  }
}

// 저장한 뒤 새 버전을 받을 때까지는 다시 저장하지 못하게 한다. 그사이 저장하면 옛 버전이라 거절된다.
function useSaveTask() {
  const router = useRouter();
  const task = useTask();
  const [refreshing, start] = useTransition();
  return {
    ...task,
    busy: task.busy || refreshing,
    refresh: () => start(() => router.refresh()),
  };
}

// 고른 파일을 저장하기 전에 보여 준다. 형식과 크기는 서버가 다시 확인한다.
function usePicture() {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<{ file: File; url: string } | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => () => void (picked && URL.revokeObjectURL(picked.url)), [picked]);
  const clear = () => {
    setPicked(null);
    setProblem("");
    if (input.current) input.current.value = "";
  };
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!TYPES.includes(file.type)) {
      clear();
      setProblem("JPG나 PNG 사진만 올릴 수 있습니다. 아이폰의 HEIC 사진은 JPG로 바꿔 주세요.");
    } else if (file.size > PICTURE.mb * 1024 * 1024) {
      clear();
      setProblem(`사진은 ${PICTURE.mb}MB까지 올릴 수 있습니다.`);
    } else {
      setProblem("");
      setPicked({ file, url: URL.createObjectURL(file) });
    }
  };
  return { input, picked, problem, clear, choose };
}

export function CoverEditor({
  id,
  version,
  ...view
}: { id: string; version: number } & Omit<ComponentProps<typeof CareerView>, "links">) {
  const task = useSaveTask();
  const photo = usePicture();
  const [preset, setPreset] = useState<number | null>(null);
  const [mobile, setMobile] = useState(false);
  const [done, setDone] = useState("");
  const saved = view.cover;
  const cover = photo.picked
    ? { preset: saved.preset, src: photo.picked.url }
    : preset
      ? { preset, src: null }
      : saved;
  const current = cover.src ? null : cover.preset;
  const changed =
    photo.picked !== null || (preset !== null && (saved.src || preset !== saved.preset));
  const save = () =>
    task.run(async () => {
      setDone("");
      if (photo.picked) await upload("cover", id, version, photo.picked.file);
      else {
        const result = await coverAction(id, version, preset ?? 0);
        if (result.error) throw new Error(result.error);
      }
      photo.clear();
      setPreset(null);
      setDone("대표 이미지를 저장했습니다.");
      task.refresh();
    });
  return (
    <div className="looks">
      <section className="panel looks-tools" aria-labelledby="cover-heading">
        <h2 id="cover-heading">대표 이미지</h2>
        <fieldset className="cover-choices">
          <legend>기본 그림</legend>
          {COVER_PRESETS.map((n) => (
            <label key={n}>
              <input
                type="radio"
                name="preset"
                checked={current === n}
                onChange={() => {
                  photo.clear();
                  setDone("");
                  setPreset(n);
                }}
              />
              <CoverArt preset={n} color={view.color} />
              <span className="visually-hidden">기본 그림 {n}</span>
            </label>
          ))}
        </fieldset>
        <label>
          사진 올리기
          <input
            ref={photo.input}
            type="file"
            accept={PICTURE.types}
            onChange={(event) => {
              setDone("");
              photo.choose(event);
            }}
          />
          <span className="field-help">
            JPG·PNG 한 장, {PICTURE.mb}MB까지. 가로로 긴 사진이 잘 맞습니다. 사진에 든 위치 정보는
            지우고 저장합니다.
          </span>
        </label>
        <p className="notice">
          사진을 쓸 권리가 있는지, 사진에 찍힌 사람이 공개에 동의했는지 확인해 주세요.
        </p>
        {photo.problem ? (
          <p className="alert danger" role="alert">
            {photo.problem}
          </p>
        ) : null}
        {preset && saved.src && !photo.picked ? (
          <p className="alert warning">저장하면 지금 올려 둔 사진은 지워집니다.</p>
        ) : null}
        {task.notice}
        {done && !changed && !task.busy ? (
          <p className="alert success" role="status">
            {done}
          </p>
        ) : null}
        <div className="button-row">
          <button type="button" disabled={!changed || task.busy} onClick={save}>
            {task.busy ? "저장 중…" : "대표 이미지 저장"}
          </button>
          {changed ? (
            <button
              type="button"
              className="secondary"
              disabled={task.busy}
              onClick={() => {
                photo.clear();
                setPreset(null);
              }}
            >
              고르기 전으로
            </button>
          ) : null}
        </div>
      </section>
      <section className="looks-preview" aria-labelledby="look-preview">
        <div className="looks-bar">
          <h2 id="look-preview">미리 보기</h2>
          <fieldset className="split-switch">
            <legend className="visually-hidden">화면 크기</legend>
            <button
              type="button"
              className="secondary"
              aria-pressed={!mobile}
              onClick={() => setMobile(false)}
            >
              PC
            </button>
            <button
              type="button"
              className="secondary"
              aria-pressed={mobile}
              onClick={() => setMobile(true)}
            >
              휴대폰
            </button>
          </fieldset>
        </div>
        <div className={mobile ? "career-frame phone" : "career-frame"}>
          <CareerView {...view} cover={cover} />
        </div>
      </section>
    </div>
  );
}

// 저장된 값이 바뀌면 key로 새로 그린다. 다른 사람이 바꾼 색이 화면에 옛 값으로 남았다가 되돌려 저장되지 않게 한다.
function BrandFields({
  company,
  color,
  workplace,
  logo,
}: {
  company: string;
  color: string;
  workplace: string[];
  logo: string | null;
}) {
  const [value, setValue] = useState(color);
  const valid = /^#[0-9a-f]{6}$/i.test(value.trim());
  const shown = valid ? value.trim().toLowerCase() : DEFAULT_COLOR;
  return (
    <>
      <BrandScope color={shown} className="career-view brand-sample">
        <CareerHead company={company} logo={logo} />
        <div className="career-band">
          <span className="career-title">공고 제목</span>
          <span className="career-go">지원서 쓰기</span>
        </div>
      </BrandScope>
      <fieldset className="brand-colors">
        <legend>회사 색</legend>
        {Object.entries(BRAND_COLORS).map(([hex, name]) => (
          <label key={hex}>
            <input
              type="radio"
              name="swatch"
              checked={shown === hex && valid}
              onChange={() => setValue(hex)}
            />
            <svg viewBox="0 0 32 32" aria-hidden="true">
              <rect width="32" height="32" rx="8" fill={hex} />
            </svg>
            {name}
          </label>
        ))}
      </fieldset>
      <div className="brand-custom">
        <label>
          직접 입력
          <input
            type="text"
            name="color"
            required
            maxLength={7}
            pattern="#[0-9a-fA-F]{6}"
            title="#2f5bea처럼 #과 여섯 자리"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <label>
          색 고르기
          <input type="color" value={shown} onChange={(event) => setValue(event.target.value)} />
        </label>
      </div>
      <p className="field-help">
        이 색 위의 글자는 읽기 쉽게 {onBrand(shown) === "#ffffff" ? "흰색" : "검은색"}으로 보입니다.
      </p>
      <label>
        일하는 환경
        <textarea
          name="workplace"
          rows={4}
          defaultValue={workplace.join("\n")}
          placeholder={"한 줄에 하나씩 적습니다\n예: 시차 출퇴근"}
        />
        <span className="field-help">
          {WORKPLACE.count}줄까지, 한 줄에 {WORKPLACE.length}자까지. 실제로 누릴 수 있는 것만 적어
          주세요. 바꾸면 앞으로 게시하는 공고부터 보이고, 이미 게시한 공고는 그대로입니다.
        </span>
      </label>
    </>
  );
}

// 회사 공통(P1). 색은 저장하기 전에 위의 견본으로 확인한다.
export function BrandForm({
  company,
  color,
  workplace,
  logo,
  version,
}: {
  company: string;
  color: string;
  workplace: string[];
  logo: string | null;
  version: number;
}) {
  const { state, pending, form } = useAtsForm(brandAction);
  const removal = useAtsForm(removeLogoAction);
  const task = useSaveTask();
  const picture = usePicture();
  const [done, setDone] = useState("");
  const saveLogo = () =>
    task.run(async () => {
      if (!picture.picked) return;
      setDone("");
      await upload("logo", "", version, picture.picked.file);
      picture.clear();
      setDone("로고를 저장했습니다.");
      task.refresh();
    });
  return (
    <>
      <form {...form} action={form.action} className="form">
        <input type="hidden" name="version" value={version} />
        <BrandFields
          key={JSON.stringify([color, workplace])}
          company={company}
          color={color}
          workplace={workplace}
          logo={picture.picked?.url ?? logo}
        />
        <Result state={state} />
        <button type="submit" disabled={pending || task.busy}>
          {pending ? "저장 중…" : "색과 일하는 환경 저장"}
        </button>
      </form>
      <div className="form brand-logo">
        <label>
          로고 {logo ? "바꾸기" : "올리기"}
          <input ref={picture.input} type="file" accept={PICTURE.types} onChange={picture.choose} />
          <span className="field-help">
            JPG·PNG, {PICTURE.mb}MB까지. 배경이 투명한 PNG는 어두운 화면에서도 보이는지 확인해
            주세요.
          </span>
        </label>
        {picture.problem ? (
          <p className="alert danger" role="alert">
            {picture.problem}
          </p>
        ) : null}
        {task.notice}
        {done && logo && !picture.picked && !task.busy ? (
          <p className="alert success" role="status">
            {done}
          </p>
        ) : null}
        <div className="button-row">
          <button
            type="button"
            disabled={!picture.picked || task.busy || pending}
            onClick={saveLogo}
          >
            {task.busy ? "저장 중…" : "로고 저장"}
          </button>
          {logo ? (
            <form {...removal.form} action={removal.form.action}>
              <input type="hidden" name="version" value={version} />
              <button type="submit" className="secondary" disabled={removal.pending || task.busy}>
                {removal.pending ? "지우는 중…" : "로고 지우기"}
              </button>
            </form>
          ) : null}
        </div>
        <Result state={removal.state} />
      </div>
    </>
  );
}
