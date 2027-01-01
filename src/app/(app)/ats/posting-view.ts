import type { viewPosting } from "@/modules/ats";

// HR 미리 보기에 넘길 값. 그림은 로그인한 사람만 받는 주소에서 가져온다.
export function previewOf(p: Awaited<ReturnType<typeof viewPosting>>) {
  const url = (query: Record<string, string>) =>
    `/api/ats/picture?${new URLSearchParams(query).toString()}`;
  return {
    company: p.company,
    color: p.brand.color,
    logo: p.brand.hasLogo ? url({ kind: "logo", v: String(p.brand.version) }) : null,
    cover: {
      preset: p.cover.preset,
      src: p.cover.hasImage ? url({ kind: "cover", id: p.id, v: String(p.cover.version) }) : null,
    },
    content: p.content,
    workplace: p.workplace,
    flow: p.flow,
    retentionDays: p.retentionDays,
  };
}
