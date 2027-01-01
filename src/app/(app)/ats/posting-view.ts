import type { viewPosting } from "@/modules/ats";
import { shownSections } from "@/modules/ats/client";
import { coverUrl, logoUrl, photoUrl, withPhotos } from "../../careers/[slug]/pictures";
import type { PortalPosting } from "../../portal-html";

type Posting = Awaited<ReturnType<typeof viewPosting>>;
const sectionsOf = (p: Posting) => shownSections({ ...p.content, ...p.shared }, p.photos);

// HR 미리 보기에 넘길 값. 그림은 로그인한 사람만 받는 주소에서 가져온다.
const url = (query: Record<string, string>) =>
  `/api/ats/picture?${new URLSearchParams(query).toString()}`;
export const previewPhoto = (id: string) => url({ kind: "photo", id });
export function previewOf(p: Posting) {
  return {
    company: p.company,
    color: p.brand.color,
    logo: p.brand.hasLogo ? url({ kind: "logo", v: String(p.brand.version) }) : null,
    cover: {
      preset: p.cover.preset,
      src: p.cover.hasImage ? url({ kind: "cover", id: p.id, v: String(p.cover.version) }) : null,
    },
    content: p.content,
    sections: withPhotos(sectionsOf(p), previewPhoto),
    flow: p.flow,
    retentionDays: p.retentionDays,
  };
}

// 잡포털용 HTML에 쓸 값(K4). 밖에서 볼 수 있는 공고에서만 만든다. 그림은 누구나 받는 주소를 쓴다.
export function portalOf(p: Posting): PortalPosting | null {
  if (p.status !== "published" || !p.career.open || p.overdue) return null;
  const { slug } = p.career;
  return {
    company: p.company,
    color: p.brand.color,
    logo: logoUrl(slug, p.brand),
    cover: coverUrl(slug, p.id, p.cover),
    content: p.content,
    sections: withPhotos(sectionsOf(p), photoUrl(slug)),
    flow: p.flow,
    path: `/careers/${slug}/${p.id}`,
  };
}
