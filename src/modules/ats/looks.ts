// 2-3h-4·5 공고 꾸미기(PRD 5.2 v1.30.116, v1.30.118).
// - 회사 공통(로고, 회사 색, 회사 소개, 복지): 전사 HR. 대표 이미지와 사진: 그 공고를 고칠 수 있는 HR.
// - 그림은 여기서 새로 저장한 것만 둔다. 원본과 사진 정보(찍은 곳, 기기)는 남기지 않는다.
// DB 정책과 트리거(0069, 0070)가 같은 규칙을 다시 막는다.
import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import sharp from "sharp";
import type { Tx } from "@/db/client";
import { AccessDeniedError, recordAudit } from "@/modules/auth";
import {
  BENEFIT,
  BENEFITS,
  type Benefit,
  type BenefitIcon,
  COVER_PRESETS,
  DEFAULT_COLOR,
  INTRO_MAX,
  isOwnBenefit,
  PHOTO,
  PHOTO_SECTIONS,
  PICTURE,
} from "./labels";
import { atsBrand, atsPostingLooks, atsPostingPhotos, atsPostings } from "./schema";
import { AtsError, clean, invalid, requireRead, UUID_RE } from "./service";

const MAX_PIXELS = 40_000_000;
const LIMITS = { cover: 2 * 1024 * 1024, photo: 1024 * 1024, logo: 512 * 1024 } as const;
export type PictureKind = keyof typeof LIMITS;

const stale = (what: string) =>
  new AtsError(
    "CONFLICT",
    `그사이 ${what}이(가) 바뀌었습니다. 새로 고쳐 확인한 뒤 다시 시도해 주세요.`,
  );

// ---- 그림 ----

// 큰 사진 여러 장을 한꺼번에 풀어 메모리를 다 쓰지 않게 하나씩 처리한다.
let working: Promise<unknown> = Promise.resolve();
function inTurn<T>(fn: () => Promise<T>) {
  const run = working.then(fn);
  working = run.catch(() => {});
  return run;
}

const unreadable = () =>
  invalid(
    "사진을 읽을 수 없습니다. JPG나 PNG 파일인지 확인해 주세요. 아이폰의 HEIC 사진은 JPG로 바꿔 올려 주세요.",
  );

export async function normalizePicture(kind: PictureKind, input: Uint8Array) {
  if (input.length > PICTURE.mb * 1024 * 1024) {
    throw invalid(`사진은 ${PICTURE.mb}MB까지 올릴 수 있습니다.`);
  }
  // 다른 형식의 해석기가 외부 파일을 읽지 않게 앞부분부터 본다.
  const head = Buffer.from(input.subarray(0, 8)).toString("hex");
  if (!head.startsWith("ffd8ff") && head !== "89504e470d0a1a0a") throw unreadable();
  return inTurn(async () => {
    try {
      const image = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" });
      const meta = await image.metadata();
      if ((meta.format !== "jpeg" && meta.format !== "png") || (meta.pages ?? 1) !== 1) {
        throw new Error();
      }
      // 찍은 방향대로 돌린 뒤 저장한다. sharp는 따로 시키지 않으면 사진 정보를 옮기지 않는다.
      if (kind === "logo") {
        // 색이 복잡한 로고는 크기 상한을 넘을 수 있어 더 작게 줄인다. 화면에서는 32px 높이로 보인다.
        for (const side of [400, 200]) {
          const logo = await image
            .clone()
            .rotate()
            .resize(side, side, { fit: "inside", withoutEnlargement: true })
            .png({ compressionLevel: 9 })
            .toBuffer();
          if (logo.length <= LIMITS.logo) return logo;
        }
        throw new Error();
      }
      const resized = image
        .rotate()
        .resize(kind === "cover" ? 1920 : 1600, kind === "cover" ? 1080 : 1600, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .flatten({ background: "#ffffff" });
      for (const quality of [82, 65, 45]) {
        const saved = await resized.clone().jpeg({ quality }).toBuffer();
        if (saved.length <= LIMITS[kind]) return saved;
      }
      throw new Error();
    } catch {
      throw unreadable();
    }
  });
}

// ---- 회사 공통 ----

// 그림 자체는 따로 읽는다. 여기서는 있는지만 본다.
export async function readBrand(tx: Tx) {
  const [row] = await tx
    .select({
      color: atsBrand.color,
      intro: atsBrand.intro,
      benefits: atsBrand.benefits,
      hasLogo: sql<boolean>`${atsBrand.logo} is not null`,
      version: atsBrand.version,
    })
    .from(atsBrand);
  return row ?? { color: DEFAULT_COLOR, intro: "", benefits: [], hasLogo: false, version: 0 };
}

export async function requireBrandEditor(tx: Tx) {
  const access = await requireRead(tx);
  if (!access.canSetRetention) {
    throw new AccessDeniedError(
      "로고, 회사 색, 회사 소개, 복지는 전사 범위 HR 담당자만 바꿀 수 있습니다.",
      { action: "ats.brand.update" },
    );
  }
}

async function saveBrand(
  tx: Tx,
  version: number,
  set: Partial<Pick<typeof atsBrand.$inferInsert, "color" | "intro" | "benefits" | "logo">>,
  changed: string[],
) {
  const rows = await tx
    .insert(atsBrand)
    .values(set)
    .onConflictDoUpdate({
      target: atsBrand.tenantId,
      set: { ...set, version: version + 1 },
      setWhere: eq(atsBrand.version, version),
    })
    .returning({ version: atsBrand.version });
  if (rows[0]?.version !== version + 1) throw stale("회사 꾸미기 설정");
  await recordAudit(tx, {
    action: "ats.brand.update",
    targetType: "ats_brand",
    detail: { changed, version: version + 1 },
  });
}

// 기본 항목은 이름을 여기서 정한다. 화면이 보낸 이름은 직접 추가한 항목에만 쓴다(K2).
function checkBenefits(input: unknown): Benefit[] {
  const wrong = () => invalid("복지 항목을 다시 선택해 주세요.");
  if (!Array.isArray(input) || input.length > 100) throw wrong();
  const used = new Set<string>();
  const list = input.flatMap((x: unknown): Benefit[] => {
    const { icon, name, detail } = (x ?? {}) as Record<string, unknown>;
    if (typeof icon !== "string" || typeof name !== "string" || typeof detail !== "string") {
      throw wrong();
    }
    const note = clean(detail, "복지 설명", BENEFIT.detail);
    if (icon !== "custom" && !Object.hasOwn(BENEFITS, icon)) throw wrong();
    if (icon === "custom" || (x as Benefit).own === true) {
      const label = clean(name, "복지 이름", BENEFIT.name);
      if (!label && note) throw invalid("직접 추가한 복지의 이름을 적어 주세요.");
      if (!label) return [];
      const row = { icon: icon as BenefitIcon, name: label, detail: note };
      return [icon === "custom" ? row : { ...row, own: true }];
    }
    if (used.has(icon)) throw wrong();
    used.add(icon);
    const key = icon as keyof typeof BENEFITS;
    return [{ icon: key, name: BENEFITS[key], detail: note }];
  });
  if (list.filter(isOwnBenefit).length > BENEFIT.custom) {
    throw invalid(`복지는 ${BENEFIT.custom}개까지 직접 추가할 수 있습니다.`);
  }
  return list;
}
// DB의 jsonb는 키 순서를 바꿔 돌려주므로 순서를 맞춰 견준다.
export const sameBenefits = (a: Benefit[], b: Benefit[]) => {
  const key = (list: Benefit[]) =>
    JSON.stringify(list.map((x) => [x.icon, x.name, x.detail, isOwnBenefit(x)]));
  return key(a) === key(b);
};

export async function setBrand(
  tx: Tx,
  input: { color: string; intro: string; benefits: unknown; version: number },
) {
  await requireBrandEditor(tx);
  const color = input.color.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) {
    throw invalid("회사 색은 #2f5bea처럼 #과 여섯 자리(0~9, a~f)로 입력해 주세요.");
  }
  const intro = clean(input.intro, "회사 소개", INTRO_MAX, true);
  const benefits = checkBenefits(input.benefits);
  const before = await readBrand(tx);
  if (before.version !== input.version) throw stale("회사 꾸미기 설정");
  const changed = [
    ...(before.color === color ? [] : ["color"]),
    ...(before.intro === intro ? [] : ["intro"]),
    ...(sameBenefits(before.benefits, benefits) ? [] : ["benefits"]),
  ];
  if (changed.length === 0) throw invalid("바뀐 내용이 없습니다.");
  await saveBrand(tx, input.version, { color, intro, benefits }, changed);
}

// logo는 normalizePicture가 돌려준 그림이다. null이면 로고를 지운다.
export async function setLogo(tx: Tx, version: number, logo: Buffer | null) {
  await requireBrandEditor(tx);
  const before = await readBrand(tx);
  if (before.version !== version) throw stale("회사 꾸미기 설정");
  if (!logo && !before.hasLogo) throw invalid("지울 로고가 없습니다.");
  await saveBrand(tx, version, { logo }, ["logo"]);
}

// ---- 공고의 대표 이미지 ----

export async function readCover(tx: Tx, postingId: string) {
  const [row] = await tx
    .select({
      preset: atsPostingLooks.preset,
      hasImage: sql<boolean>`${atsPostingLooks.image} is not null`,
      version: atsPostingLooks.version,
    })
    .from(atsPostingLooks)
    .where(eq(atsPostingLooks.postingId, postingId));
  return row ?? { preset: 1, hasImage: false, version: 0 };
}

export async function requireCoverEditor(tx: Tx, id: string, action = "ats.posting.cover") {
  const access = await requireRead(tx);
  const [row] = UUID_RE.test(id)
    ? await tx
        .select({ orgId: atsPostings.orgId, status: atsPostings.status })
        .from(atsPostings)
        .where(eq(atsPostings.id, id))
    : [];
  if (!row) throw new AtsError("NOT_FOUND", "채용 공고를 찾을 수 없습니다.");
  if (!access.writes(row.orgId)) {
    throw new AccessDeniedError(
      "이 조직의 채용 공고는 전사 HR 또는 담당 범위 HR만 바꿀 수 있습니다.",
      { action, targetType: "ats_posting", targetId: id },
    );
  }
  if (row.status !== "draft" && row.status !== "published") {
    throw new AtsError("CONFLICT", "마감하거나 종료한 공고는 꾸밀 수 없습니다.");
  }
}

// 대표 이미지와 사진은 한 version으로 센다. 그사이 누가 바꿨으면 거절한다.
async function saveLook(
  tx: Tx,
  id: string,
  version: number,
  set: Partial<Pick<typeof atsPostingLooks.$inferInsert, "preset" | "image">> = {},
) {
  const rows = await tx
    .insert(atsPostingLooks)
    .values({ postingId: id, ...set })
    .onConflictDoUpdate({
      target: [atsPostingLooks.tenantId, atsPostingLooks.postingId],
      set: { ...set, version: version + 1 },
      setWhere: eq(atsPostingLooks.version, version),
    })
    .returning({ version: atsPostingLooks.version });
  if (rows[0]?.version !== version + 1) throw stale("대표 이미지나 사진");
}

// 기본 그림을 고르면 올린 사진은 지운다. 사진은 normalizePicture가 돌려준 그림이다.
export async function setCover(
  tx: Tx,
  id: string,
  version: number,
  cover: { preset: number } | { image: Buffer },
) {
  await requireCoverEditor(tx, id);
  if ("preset" in cover && !COVER_PRESETS.includes(cover.preset)) {
    throw invalid("대표 이미지를 다시 선택해 주세요.");
  }
  const before = await readCover(tx, id);
  if (before.version !== version) throw stale("대표 이미지나 사진");
  if ("preset" in cover && !before.hasImage && before.preset === cover.preset) {
    throw invalid("바뀐 내용이 없습니다.");
  }
  const set = "preset" in cover ? { preset: cover.preset, image: null } : { image: cover.image };
  await saveLook(tx, id, version, set);
  await recordAudit(tx, {
    action: "ats.posting.cover",
    targetType: "ats_posting",
    targetId: id,
    detail: { version: version + 1, kind: "preset" in cover ? "preset" : "photo" },
  });
}

// ---- 공고 사진(K3) ----

export const readPhotos = (tx: Tx, postingId: string) =>
  tx
    .select({
      id: atsPostingPhotos.id,
      section: atsPostingPhotos.section,
      caption: atsPostingPhotos.caption,
    })
    .from(atsPostingPhotos)
    .where(eq(atsPostingPhotos.postingId, postingId))
    .orderBy(asc(atsPostingPhotos.position), asc(atsPostingPhotos.id));

// image는 normalizePicture가 돌려준 그림이다. 맨 뒤에 붙인다.
export async function addPhoto(
  tx: Tx,
  id: string,
  version: number,
  { section, image }: { section: string; image: Buffer },
) {
  await requireCoverEditor(tx, id, "ats.posting.photos");
  const target = PHOTO_SECTIONS.find((key) => key === section);
  if (!target) throw invalid("사진을 넣을 칸을 다시 선택해 주세요.");
  await saveLook(tx, id, version);
  const count = (await readPhotos(tx, id)).length;
  if (count >= PHOTO.count) throw invalid(`사진은 공고마다 ${PHOTO.count}장까지 올릴 수 있습니다.`);
  await tx
    .insert(atsPostingPhotos)
    .values({ postingId: id, section: target, position: count + 1, image });
  await recordAudit(tx, {
    action: "ats.posting.photos",
    targetType: "ats_posting",
    targetId: id,
    detail: { version: version + 1, kind: "add", section: target },
  });
}

// 남길 사진을 보일 순서대로 받는다. 빠진 사진은 지운다.
export async function setPhotos(
  tx: Tx,
  id: string,
  version: number,
  list: { id: string; caption: string }[],
) {
  await requireCoverEditor(tx, id, "ats.posting.photos");
  const next = list.map((p) => ({
    id: p.id,
    caption: clean(p.caption, "사진 설명", PHOTO.caption),
  }));
  await saveLook(tx, id, version);
  const before = await readPhotos(tx, id);
  const ids = new Set(next.map((p) => p.id));
  if (ids.size !== next.length || next.some((p) => !before.some((b) => b.id === p.id))) {
    throw invalid("사진 목록을 다시 확인해 주세요.");
  }
  if (JSON.stringify(before.map(({ id, caption }) => ({ id, caption }))) === JSON.stringify(next)) {
    throw invalid("바뀐 내용이 없습니다.");
  }
  await tx
    .delete(atsPostingPhotos)
    .where(
      and(
        eq(atsPostingPhotos.postingId, id),
        ids.size > 0 ? notInArray(atsPostingPhotos.id, [...ids]) : undefined,
      ),
    );
  for (const [i, { id: photo, caption }] of next.entries()) {
    await tx
      .update(atsPostingPhotos)
      .set({ position: i + 1, caption })
      .where(and(eq(atsPostingPhotos.postingId, id), eq(atsPostingPhotos.id, photo)));
  }
  await recordAudit(tx, {
    action: "ats.posting.photos",
    targetType: "ats_posting",
    targetId: id,
    detail: { version: version + 1, kind: "edit", removed: before.length - next.length },
  });
}

// 밖에 보일 사진인지 가리는 데 쓴다.
export async function photoPlace(tx: Tx, photoId: string) {
  const [row] = UUID_RE.test(photoId)
    ? await tx
        .select({ postingId: atsPostingPhotos.postingId, section: atsPostingPhotos.section })
        .from(atsPostingPhotos)
        .where(eq(atsPostingPhotos.id, photoId))
    : [];
  return row ?? null;
}

// 지원자에게 보일 전형 절차(P3). 접수는 빼고 끝에 최종 합격을 더한다.
export async function readFlow(tx: Tx, postingId: string) {
  const { rows } = await tx.execute<{ flow: string[] }>(
    sql`select public.app_ats_posting_flow(${postingId}::uuid) as flow`,
  );
  const flow = rows[0]?.flow ?? [];
  const last = "최종 합격";
  return flow.length === 0 || flow.at(-1) === last ? flow : [...flow, last];
}

// 볼 수 있는지는 RLS가 정한다. 없으면 null이다. id는 대표 이미지면 공고, 사진이면 사진의 번호다.
export async function readPicture(tx: Tx, kind: PictureKind, id?: string) {
  if (kind === "logo") {
    const [row] = await tx.select({ image: atsBrand.logo }).from(atsBrand);
    return row?.image ?? null;
  }
  if (!id || !UUID_RE.test(id)) return null;
  if (kind === "photo") {
    const [row] = await tx
      .select({ image: atsPostingPhotos.image })
      .from(atsPostingPhotos)
      .where(eq(atsPostingPhotos.id, id));
    return row?.image ?? null;
  }
  const [row] = await tx
    .select({ image: atsPostingLooks.image })
    .from(atsPostingLooks)
    .where(eq(atsPostingLooks.postingId, id));
  return row?.image ?? null;
}

export async function viewPicture(tx: Tx, kind: PictureKind, id: string) {
  await requireRead(tx);
  return readPicture(tx, kind, id);
}
