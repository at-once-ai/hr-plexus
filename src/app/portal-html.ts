import {
  careerText,
  degreeText,
  EMPLOYMENT_TYPES,
  onBrand,
  type PostingContent,
  SECTIONS,
} from "@/modules/ats/client";
import type { CareerSection } from "./career-sections";

export type PortalPosting = {
  company: string;
  color: string;
  logo: string | null;
  cover: string | null;
  content: PostingContent;
  sections: CareerSection[];
  flow: string[];
  // 우리 채용 페이지의 공고 주소(/careers/...)
  path: string;
};

const esc = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
const block = (value: string) => esc(value).replace(/\n/g, "<br>");

// 사람인·잡코리아의 HTML 입력 칸에 붙여 넣을 공고(K4).
// - 사람인은 가로 860px까지이고 <style>의 모양은 적용되지 않은 사례가 있어, 모양을 태그마다 직접 적는다.
// - 글자·표·이미지·링크만 쓴다. 공고에 적은 글은 모두 esc를 거친다.
export function portalHtml(p: PortalPosting, origin: string) {
  const c = p.content;
  const url = (path: string) => esc(`${origin}${path}`);
  const ink = onBrand(p.color);
  const h2 = (title: string) =>
    `<h2 style="margin:36px 0 12px;font-size:20px;line-height:1.4;color:#1b1d22;">${esc(title)}</h2>`;
  const para = (value: string) =>
    `<p style="margin:0 0 12px;font-size:15px;line-height:1.8;color:#1b1d22;">${block(value)}</p>`;
  const text = (title: string, value: string) => (value ? h2(title) + para(value) : "");
  const lines = (title: string, items: string[]) =>
    items.length > 0
      ? `${h2(title)}<ul style="margin:0 0 12px;padding-left:20px;font-size:15px;line-height:1.8;color:#1b1d22;">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
      : "";
  // 칸을 나란히 놓는 표. 마지막 줄의 남는 칸은 비워 너비를 맞춘다.
  const grid = (cells: string[], columns: number) => {
    const rows = Array.from({ length: Math.ceil(cells.length / columns) }, (_, i) =>
      Array.from({ length: columns }, (_, j) => cells[i * columns + j]),
    );
    const width = Math.floor(100 / columns);
    return `<table style="width:100%;border-collapse:separate;border-spacing:8px;table-layout:fixed;"><tbody>${rows
      .map(
        (row) =>
          `<tr>${row
            .map((cell) =>
              cell === undefined
                ? `<td style="width:${width}%;"></td>`
                : `<td style="width:${width}%;padding:14px;vertical-align:top;background-color:#f4f5f7;font-size:14px;line-height:1.6;color:#1b1d22;word-break:keep-all;">${cell}</td>`,
            )
            .join("")}</tr>`,
      )
      .join("")}</tbody></table>`;
  };
  const named = (label: string, value: string) =>
    `<span style="color:#5b606b;">${esc(label)}</span><br><strong>${esc(value)}</strong>`;
  const section = (key: CareerSection["key"]) => {
    const s = p.sections.find((x) => x.key === key);
    if (!s) return "";
    const perks = s.benefits.map(
      (b) =>
        `<img src="${url(`/api/careers/icon?name=${b.icon}`)}" alt="" width="28" height="28" style="display:block;margin-bottom:6px;"><strong>${esc(b.name)}</strong>${b.detail ? `<br>${esc(b.detail)}` : ""}`,
    );
    const photos = s.photos
      .map(
        (x) =>
          `<p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#5b606b;"><img src="${url(x.src)}" alt="${esc(x.caption)}" style="display:block;width:100%;max-width:860px;height:auto;">${esc(x.caption)}</p>`,
      )
      .join("");
    return `${h2(SECTIONS[key])}${s.text ? para(s.text) : ""}${perks.length > 0 ? grid(perks, 3) : ""}${photos}`;
  };
  const [career, degree] = [careerText(c.criteria), degreeText(c.criteria)];
  const closes = c.closesOn ? c.closesOn.replaceAll("-", ".") : "채용할 때까지";
  return [
    `<div style="max-width:860px;margin:0 auto;padding:0 0 32px;background-color:#ffffff;color:#1b1d22;font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;text-align:left;">`,
    `<p style="margin:0;padding:16px 20px;font-size:16px;font-weight:bold;">${p.logo ? `<img src="${url(p.logo)}" alt="" height="32" style="height:32px;width:auto;vertical-align:middle;margin-right:10px;">` : ""}${esc(p.company)}</p>`,
    p.cover
      ? `<img src="${url(p.cover)}" alt="" style="display:block;width:100%;max-width:860px;height:auto;">`
      : "",
    `<div style="padding:32px 20px;background-color:${p.color};color:${ink};"><h1 style="margin:0;font-size:30px;line-height:1.35;color:${ink};">${esc(c.title)}</h1>${c.tagline ? `<p style="margin:10px 0 0;font-size:16px;line-height:1.6;color:${ink};">${esc(c.tagline)}</p>` : ""}</div>`,
    `<div style="padding:12px 20px 0;">`,
    grid(
      [
        named("고용 형태", EMPLOYMENT_TYPES[c.employmentType]),
        named("근무지", c.workLocation),
        named("모집 인원", `${c.headcount}명`),
        named("접수 마감", closes),
        ...(career ? [named("경력", career)] : []),
        ...(degree ? [named("학력", degree)] : []),
      ],
      2,
    ),
    section("company"),
    section("team"),
    text("직무 소개", c.summary),
    lines("이런 일을 해요", c.responsibilities),
    lines("이런 분을 찾아요", c.requirements),
    lines("이런 경험이 있으면 더 좋아요", c.preferred),
    text("근로조건", c.conditions),
    section("benefits"),
    section("space"),
    p.flow.length > 0
      ? h2("전형 절차") +
        grid(
          p.flow.map((name, i) => named(`${i + 1}단계`, name)),
          Math.min(p.flow.length, 4),
        )
      : "",
    c.process ? (p.flow.length > 0 ? para(c.process) : text("전형 절차", c.process)) : "",
    `<p style="margin:36px 0 0;text-align:center;"><a href="${url(p.path)}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 40px;background-color:${p.color};color:${ink};font-size:16px;font-weight:bold;text-decoration:none;">지원서 쓰기</a></p>`,
    "</div></div>",
  ].join("");
}
