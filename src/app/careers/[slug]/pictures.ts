import type { PhotoSection, shownSections } from "@/modules/ats/client";

// 지원자 화면의 그림 주소. 버전이 바뀌면 브라우저가 새로 받는다.
const url = (query: Record<string, string>) =>
  `/api/careers/picture?${new URLSearchParams(query).toString()}`;

export const logoUrl = (slug: string, brand: { hasLogo: boolean; version: number }) =>
  brand.hasLogo ? url({ kind: "logo", slug, v: String(brand.version) }) : null;
export const coverUrl = (
  slug: string,
  id: string,
  cover: { hasImage: boolean; version: number },
) => (cover.hasImage ? url({ kind: "cover", slug, id, v: String(cover.version) }) : null);

// 올린 사진은 바뀌지 않으므로 버전을 붙이지 않는다.
export const withPhotos = (
  sections: ReturnType<
    typeof shownSections<{ id: string; section: PhotoSection; caption: string }>
  >,
  src: (id: string) => string,
) => sections.map((s) => ({ ...s, photos: s.photos.map((p) => ({ ...p, src: src(p.id) })) }));
export const photoUrl = (slug: string) => (id: string) => url({ kind: "photo", slug, id });
