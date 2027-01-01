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
