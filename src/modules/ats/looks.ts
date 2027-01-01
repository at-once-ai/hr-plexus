// 2-3h-4 공고 꾸미기(PRD 5.2 v1.30.116, P1~P6).
// - 회사 공통(로고, 회사 색, 일하는 환경): 전사 HR. 대표 이미지: 그 공고를 고칠 수 있는 HR.
// - 그림은 여기서 새로 저장한 것만 둔다. 원본과 사진 정보(찍은 곳, 기기)는 남기지 않는다.
// DB 정책과 트리거(0069)가 같은 규칙을 다시 막는다.
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import type { Tx } from "@/db/client";
import { AccessDeniedError, recordAudit } from "@/modules/auth";
import { COVER_PRESETS, DEFAULT_COLOR, PICTURE, WORKPLACE } from "./labels";
import { atsBrand, atsPostingLooks, atsPostings } from "./schema";
import { AtsError, clean, invalid, requireRead, UUID_RE } from "./service";

const MAX_PIXELS = 40_000_000;
const LIMITS = { cover: 2 * 1024 * 1024, logo: 512 * 1024 } as const;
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
        .resize(1920, 1080, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" });
      for (const quality of [82, 65, 45]) {
        const cover = await resized.clone().jpeg({ quality }).toBuffer();
        if (cover.length <= LIMITS.cover) return cover;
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
      workplace: atsBrand.workplace,
      hasLogo: sql<boolean>`${atsBrand.logo} is not null`,
      version: atsBrand.version,
    })
    .from(atsBrand);
  return row ?? { color: DEFAULT_COLOR, workplace: [], hasLogo: false, version: 0 };
}

export async function requireBrandEditor(tx: Tx) {
  const access = await requireRead(tx);
  if (!access.canSetRetention) {
    throw new AccessDeniedError(
      "로고, 회사 색, 일하는 환경은 전사 범위 HR 담당자만 바꿀 수 있습니다.",
      { action: "ats.brand.update" },
    );
  }
}

async function saveBrand(
  tx: Tx,
  version: number,
  set: Partial<Pick<typeof atsBrand.$inferInsert, "color" | "workplace" | "logo">>,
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

export async function setBrand(
  tx: Tx,
  input: { color: string; workplace: string[]; version: number },
) {
  await requireBrandEditor(tx);
  const color = input.color.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) {
    throw invalid("회사 색은 #2f5bea처럼 #과 여섯 자리(0~9, a~f)로 입력해 주세요.");
  }
  const workplace = input.workplace
    .map((line) => clean(line.replace(/\t/g, " "), "일하는 환경 한 줄", WORKPLACE.length))
    .filter(Boolean);
  if (workplace.length > WORKPLACE.count) {
    throw invalid(`일하는 환경은 ${WORKPLACE.count}줄까지 입력할 수 있습니다.`);
  }
  const before = await readBrand(tx);
  if (before.version !== input.version) throw stale("회사 꾸미기 설정");
  const changed = [
    ...(before.color === color ? [] : ["color"]),
    ...(JSON.stringify(before.workplace) === JSON.stringify(workplace) ? [] : ["workplace"]),
  ];
  if (changed.length === 0) throw invalid("바뀐 내용이 없습니다.");
  await saveBrand(tx, input.version, { color, workplace }, changed);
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

export async function requireCoverEditor(tx: Tx, id: string) {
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
      { action: "ats.posting.cover", targetType: "ats_posting", targetId: id },
    );
  }
  if (row.status !== "draft" && row.status !== "published") {
    throw new AtsError("CONFLICT", "마감하거나 종료한 공고는 꾸밀 수 없습니다.");
  }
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
  if (before.version !== version) throw stale("대표 이미지");
  if ("preset" in cover && !before.hasImage && before.preset === cover.preset) {
    throw invalid("바뀐 내용이 없습니다.");
  }
  const set = "preset" in cover ? { preset: cover.preset, image: null } : { image: cover.image };
  const rows = await tx
    .insert(atsPostingLooks)
    .values({ postingId: id, ...set })
    .onConflictDoUpdate({
      target: [atsPostingLooks.tenantId, atsPostingLooks.postingId],
      set: { ...set, version: version + 1 },
      setWhere: eq(atsPostingLooks.version, version),
    })
    .returning({ version: atsPostingLooks.version });
  if (rows[0]?.version !== version + 1) throw stale("대표 이미지");
  await recordAudit(tx, {
    action: "ats.posting.cover",
    targetType: "ats_posting",
    targetId: id,
    detail: { version: version + 1, kind: "preset" in cover ? "preset" : "photo" },
  });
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

// 볼 수 있는지는 RLS가 정한다. 없으면 null이다.
export async function readPicture(tx: Tx, kind: PictureKind, postingId?: string) {
  if (kind === "logo") {
    const [row] = await tx.select({ image: atsBrand.logo }).from(atsBrand);
    return row?.image ?? null;
  }
  if (!postingId || !UUID_RE.test(postingId)) return null;
  const [row] = await tx
    .select({ image: atsPostingLooks.image })
    .from(atsPostingLooks)
    .where(eq(atsPostingLooks.postingId, postingId));
  return row?.image ?? null;
}

export async function viewPicture(tx: Tx, kind: PictureKind, postingId: string) {
  await requireRead(tx);
  return readPicture(tx, kind, postingId);
}
