"use client";

import { useRouter } from "next/navigation";
import {
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  BENEFIT,
  BENEFIT_GROUPS,
  BENEFITS,
  type Benefit,
  type BenefitIcon,
  BRAND_COLORS,
  COVER_PRESETS,
  DEFAULT_COLOR,
  INTRO_MAX,
  isOwnBenefit,
  onBrand,
  PHOTO,
  PHOTO_SECTIONS,
  type PhotoSection,
  PICTURE,
  SECTIONS,
  type SectionKey,
} from "@/modules/ats/client";
import { BrandScope } from "../../career-brand";
import { BenefitMark } from "../../career-sections";
import { CareerHead, CareerView, CoverArt } from "../../career-view";
import { ApiFailure, useTask } from "../client-task";
import { brandAction, coverAction, photosAction, removeLogoAction } from "./actions";
import { Result, useAtsForm } from "./forms";

const TYPES = PICTURE.types.split(",");

async function upload(
  kind: "cover" | "logo" | "photo",
  id: string,
  version: number,
  file: File,
  section = "",
) {
  const body = new FormData();
  body.set("file", file);
  let response: Response;
  let data: { error?: unknown };
  try {
    response = await fetch("/api/ats/picture", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "X-Ats-Kind": kind,
        "X-Ats-Id": id,
        "X-Ats-Version": String(version),
        "X-Ats-Section": section,
      },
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

const problemOf = (file: File) =>
  !TYPES.includes(file.type)
    ? "JPG나 PNG 사진만 올릴 수 있습니다. 아이폰의 HEIC 사진은 JPG로 바꿔 주세요."
    : file.size > PICTURE.mb * 1024 * 1024
      ? `사진은 ${PICTURE.mb}MB까지 올릴 수 있습니다.`
      : "";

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
    const wrong = problemOf(file);
    if (wrong) clear();
    else setPicked({ file, url: URL.createObjectURL(file) });
    setProblem(wrong);
  };
  return { input, picked, problem, clear, choose };
}

export function CoverEditor({
  id,
  version,
  children,
  ...view
}: { id: string; version: number; children: ReactNode } & Omit<
  ComponentProps<typeof CareerView>,
  "links"
>) {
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
      <div className="looks-side">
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
        {children}
      </div>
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

type Photo = { id: string; section: PhotoSection; caption: string; src: string };

// 공고 사진(K3). 올리면 바로 저장되고, 순서·설명·지우기는 저장 단추로 한꺼번에 저장한다.
export function PhotoEditor({
  id,
  version,
  photos,
  shown,
}: {
  id: string;
  version: number;
  photos: Photo[];
  shown: SectionKey[];
}) {
  const task = useSaveTask();
  const input = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState<PhotoSection>("space");
  const [list, setList] = useState(photos);
  const [said, setSaid] = useState("");
  const left = PHOTO.count - photos.length;
  const pick = (rows: Photo[]) => JSON.stringify(rows.map((p) => [p.id, p.caption.trim()]));
  // 저장된 사진이 바뀐 때만 목록을 새로 맞춘다. 대표 이미지만 저장하면 고치던 설명을 지우지 않는다.
  const saved = pick(photos);
  const [seen, setSeen] = useState(saved);
  if (saved !== seen) {
    setSeen(saved);
    setList(photos);
  }
  const changed = pick(list) !== saved;
  const add = (files: File[]) =>
    task.run(async () => {
      setSaid("");
      const wrong = files.map(problemOf).find(Boolean);
      if (wrong) throw new Error(wrong);
      if (files.length > left) throw new Error(`앞으로 ${left}장까지 더 올릴 수 있습니다.`);
      let done = 0;
      try {
        for (const file of files) {
          setSaid(`${files.length}장 가운데 ${done + 1}번째를 올리는 중입니다.`);
          await upload("photo", id, version + done, file, section);
          done += 1;
        }
        setSaid(`${done}장을 올렸습니다.`);
      } catch (error) {
        setSaid(done > 0 ? `${done}장을 올렸고 나머지는 올리지 못했습니다.` : "");
        throw error;
      } finally {
        if (input.current) input.current.value = "";
        if (done > 0) task.refresh();
      }
    });
  const save = () =>
    task.run(async () => {
      setSaid("");
      const result = await photosAction(
        id,
        version,
        list.map((p) => ({ id: p.id, caption: p.caption })),
      );
      if (result.error) throw new Error(result.error);
      setSaid("저장했습니다.");
      task.refresh();
    });
  // 같은 칸 안에서 앞뒤 사진과 자리를 바꾼다.
  const move = (photo: Photo, step: -1 | 1) => {
    const group = list.filter((p) => p.section === photo.section);
    const other = group[group.indexOf(photo) + step];
    if (!other) return;
    setList(list.map((p) => (p === photo ? other : p === other ? photo : p)));
  };
  return (
    <section className="panel looks-tools" aria-labelledby="photos-heading">
      <h2 id="photos-heading">
        공고 사진 {photos.length}/{PHOTO.count}
      </h2>
      <label>
        넣을 칸
        <select
          value={section}
          onChange={(event) => setSection(event.target.value as PhotoSection)}
        >
          {PHOTO_SECTIONS.map((key) => (
            <option key={key} value={key}>
              {SECTIONS[key]}
            </option>
          ))}
        </select>
        {shown.includes(section) ? null : (
          <span className="field-help">
            이 칸은 지금 보이지 않게 되어 있습니다. "공고 고치기"에서 켜 주세요.
          </span>
        )}
      </label>
      <label>
        사진 여러 장 올리기
        <input
          ref={input}
          type="file"
          multiple
          accept={PICTURE.types}
          disabled={task.busy || changed || left === 0}
          onChange={(event) => add([...(event.target.files ?? [])])}
        />
        <span className="field-help">
          고르면 바로 저장됩니다. JPG·PNG, 한 장에 {PICTURE.mb}MB까지. 사진을 쓸 권리와 찍힌 사람의
          동의를 먼저 확인해 주세요.
        </span>
      </label>
      {PHOTO_SECTIONS.map((key) => {
        const group = list.filter((p) => p.section === key);
        return group.length > 0 ? (
          <fieldset key={key} className="photo-group" disabled={task.busy}>
            <legend>{SECTIONS[key]}</legend>
            <ol>
              {group.map((p, i) => (
                <li key={p.id}>
                  {/* biome-ignore lint/performance/noImgElement: 이미 줄여 저장한 그림이라 다시 줄이지 않는다 */}
                  <img src={p.src} alt="" />
                  <label>
                    사진 {i + 1} 설명
                    <input
                      type="text"
                      maxLength={PHOTO.caption}
                      value={p.caption}
                      placeholder="예: 집중해서 일하는 방"
                      onChange={(event) =>
                        setList(
                          list.map((x) => (x === p ? { ...x, caption: event.target.value } : x)),
                        )
                      }
                    />
                  </label>
                  <div className="button-row">
                    <button
                      type="button"
                      className="secondary small"
                      aria-label={`사진 ${i + 1} 앞으로`}
                      disabled={i === 0}
                      onClick={() => move(p, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="secondary small"
                      aria-label={`사진 ${i + 1} 뒤로`}
                      disabled={i === group.length - 1}
                      onClick={() => move(p, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="secondary small"
                      aria-label={`사진 ${i + 1} 빼기`}
                      onClick={() => setList(list.filter((x) => x !== p))}
                    >
                      빼기
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          </fieldset>
        ) : null;
      })}
      {task.notice}
      <p className="field-help" role="status">
        {changed ? "아직 저장하지 않은 변경이 있습니다. 저장하면 미리 보기에 보입니다." : said}
      </p>
      {photos.length > 0 ? (
        <div className="button-row">
          <button type="button" disabled={!changed || task.busy} onClick={save}>
            {task.busy ? "저장 중…" : "사진 순서와 설명 저장"}
          </button>
          {changed ? (
            <button
              type="button"
              className="secondary"
              disabled={task.busy}
              onClick={() => setList(photos)}
            >
              고치기 전으로
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

type BaseKey = keyof typeof BENEFITS;
const ICON_KEYS: BenefitIcon[] = ["custom", ...(Object.keys(BENEFITS) as BaseKey[])];
const iconName = (icon: BenefitIcon) => (icon === "custom" ? "별" : BENEFITS[icon]);

// 직접 추가한 복지의 아이콘(L5). 단추를 누르면 펼쳐 고른다.
function IconPicker({
  id,
  value,
  label,
  onPick,
}: {
  id: string;
  value: BenefitIcon;
  label: string;
  onPick: (icon: BenefitIcon) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="icon-picker">
      <button
        type="button"
        className="secondary"
        aria-expanded={open}
        aria-label={`${label} 아이콘 고르기, 지금 ${iconName(value)}`}
        onClick={() => setOpen(!open)}
      >
        <BenefitMark icon={value} />
        아이콘
      </button>
      {open ? (
        <fieldset>
          <legend className="visually-hidden">{label} 아이콘</legend>
          {ICON_KEYS.map((icon) => (
            <label key={icon} title={iconName(icon)}>
              <input
                type="radio"
                name={`icon-${id}`}
                checked={icon === value}
                onChange={() => onPick(icon)}
              />
              <BenefitMark icon={icon} />
              <span className="visually-hidden">{iconName(icon)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}

// 복지 고르기(K2, L5, L6). 기본 항목은 묶음을 펼치거나 찾아 고르고 설명을 적는다. 고른 결과는 JSON 한 칸으로 보낸다.
function BenefitFields({ benefits }: { benefits: Benefit[] }) {
  // 고른 순서가 공고에 보이는 순서다.
  const [picked, setPicked] = useState<Record<string, string>>(
    Object.fromEntries(benefits.filter((b) => !isOwnBenefit(b)).map((b) => [b.icon, b.detail])),
  );
  const [custom, setCustom] = useState(
    benefits
      .filter(isOwnBenefit)
      .map((b, key) => ({ key, icon: b.icon, name: b.name, detail: b.detail })),
  );
  const [query, setQuery] = useState("");
  // 이미 고른 항목이 있는 묶음은 처음부터 펼쳐 둔다.
  const [opened] = useState(
    Object.entries(BENEFIT_GROUPS)
      .filter(([, keys]) => keys.some((key) => key in picked))
      .map(([group]) => group),
  );
  const words = query.replace(/\s/g, "").toLowerCase();
  const groups = Object.entries(BENEFIT_GROUPS)
    .map(([group, keys]) => ({
      group,
      keys: keys.filter((key) =>
        `${BENEFITS[key]}${group}`.replace(/\s/g, "").toLowerCase().includes(words),
      ),
      count: keys.filter((key) => key in picked).length,
    }))
    .filter((g) => g.keys.length > 0);
  const value = [
    ...Object.keys(picked).map((key) => ({
      icon: key,
      name: BENEFITS[key as BaseKey],
      detail: picked[key],
    })),
    ...custom.map(({ icon, name, detail }) => ({ icon, name, detail, own: true })),
  ];
  return (
    <fieldset className="benefit-picks">
      <legend>복지</legend>
      <input type="hidden" name="benefits" value={JSON.stringify(value)} />
      <p className="field-help">
        실제로 누릴 수 있는 것만 고르고 설명을 적어 주세요. 바꾸면 앞으로 게시하는 공고부터
        보입니다. 이미 게시한 공고는 "공고 고치기"에서 새로 가져올 수 있습니다.
      </p>
      <label>
        복지 찾기
        <input
          type="search"
          value={query}
          placeholder="예: 구독, 휴가"
          onChange={(event) => setQuery(event.target.value)}
          // 찾다가 Enter를 눌러도 저장되지 않게 한다.
          onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
        />
      </label>
      <p className="field-help" role="status">
        {Object.keys(picked).length}개 골랐습니다.
        {groups.length === 0 ? " 찾는 항목이 없으면 아래에서 직접 추가해 주세요." : ""}
      </p>
      {groups.map(({ group, keys, count }) => (
        <details
          key={`${group}${words ? "-찾기" : ""}`}
          open={words ? true : opened.includes(group)}
        >
          <summary>
            {group} {count > 0 ? <span className="badge">{count}개</span> : null}
          </summary>
          <ul>
            {keys.map((key) => (
              <li key={key}>
                <label className="consent">
                  <input
                    type="checkbox"
                    checked={key in picked}
                    onChange={(event) => {
                      const { [key]: _, ...rest } = picked;
                      setPicked(event.target.checked ? { ...rest, [key]: "" } : rest);
                    }}
                  />
                  <BenefitMark icon={key} />
                  {BENEFITS[key]}
                </label>
                {key in picked ? (
                  <input
                    type="text"
                    aria-label={`${BENEFITS[key]} 설명(선택)`}
                    placeholder={key === "ai" ? "예: Claude, Gemini" : "설명(선택)"}
                    maxLength={BENEFIT.detail}
                    value={picked[key]}
                    onChange={(event) => setPicked({ ...picked, [key]: event.target.value })}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {custom.map((row, i) => {
        const set = (next: Partial<typeof row>) =>
          setCustom(custom.map((x) => (x === row ? { ...x, ...next } : x)));
        return (
          <div key={row.key} className="benefit-custom">
            <label>
              직접 추가 {i + 1}
              <input
                type="text"
                maxLength={BENEFIT.name}
                value={row.name}
                placeholder="예: 반려식물 지원"
                onChange={(event) => set({ name: event.target.value })}
              />
            </label>
            <label>
              설명(선택)
              <input
                type="text"
                maxLength={BENEFIT.detail}
                value={row.detail}
                onChange={(event) => set({ detail: event.target.value })}
              />
            </label>
            <IconPicker
              id={String(row.key)}
              value={row.icon}
              label={`직접 추가 ${i + 1}`}
              onPick={(icon) => set({ icon })}
            />
            <button
              type="button"
              className="secondary"
              aria-label={`직접 추가 ${i + 1} 빼기`}
              onClick={() => setCustom(custom.filter((x) => x !== row))}
            >
              빼기
            </button>
          </div>
        );
      })}
      {custom.length < BENEFIT.custom ? (
        <button
          type="button"
          className="secondary"
          onClick={() =>
            setCustom([
              ...custom,
              {
                key: Math.max(-1, ...custom.map((x) => x.key)) + 1,
                icon: "custom",
                name: "",
                detail: "",
              },
            ])
          }
        >
          없는 복지 직접 추가
        </button>
      ) : null}
    </fieldset>
  );
}

// 저장된 값이 바뀌면 key로 새로 그린다. 다른 사람이 바꾼 색이 화면에 옛 값으로 남았다가 되돌려 저장되지 않게 한다.
function BrandFields({
  company,
  color,
  intro,
  benefits,
  logo,
}: {
  company: string;
  color: string;
  intro: string;
  benefits: Benefit[];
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
        회사 소개
        <textarea
          name="intro"
          rows={5}
          maxLength={INTRO_MAX}
          defaultValue={intro}
          placeholder="예: 2015년에 시작해 중소기업의 인사 업무를 돕는 소프트웨어를 만듭니다"
        />
        <span className="field-help">
          {INTRO_MAX.toLocaleString("ko-KR")}자까지. 앞으로 게시하는 공고부터 보입니다.
        </span>
      </label>
      <BenefitFields benefits={benefits} />
    </>
  );
}

// 회사 공통(P1). 색은 저장하기 전에 위의 견본으로 확인한다.
export function BrandForm({
  company,
  color,
  intro,
  benefits,
  logo,
  version,
}: {
  company: string;
  color: string;
  intro: string;
  benefits: Benefit[];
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
          key={JSON.stringify([color, intro, benefits])}
          company={company}
          color={color}
          intro={intro}
          benefits={benefits}
          logo={picture.picked?.url ?? logo}
        />
        <Result state={state} />
        <button type="submit" disabled={pending || task.busy}>
          {pending ? "저장 중…" : "색·회사 소개·복지 저장"}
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
