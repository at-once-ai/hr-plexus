import { CareerView } from "../../../career-view";
import { careerMetadata, loadCareer } from "../load";
import { coverUrl, logoUrl, photoUrl, withPhotos } from "../pictures";
import { ApplyForm } from "./apply-form";

export const dynamic = "force-dynamic";
export const metadata = careerMetadata("채용 공고");

export default async function CareerPostingPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const { company, brand, cover, flow, sections, posting } = await loadCareer((intake) =>
    intake.posting(slug, id),
  );
  return (
    <main className="page career-page">
      <p className="alert warning">시험용 채용 페이지입니다. 실제 개인정보를 입력하지 마세요.</p>
      <CareerView
        company={company}
        color={brand.color}
        logo={logoUrl(slug, brand)}
        cover={{ preset: cover.preset, src: coverUrl(slug, posting.id, cover) }}
        content={posting.content}
        sections={withPhotos(sections, photoUrl(slug))}
        flow={flow}
        retentionDays={posting.retentionDays}
        links={{ list: `/careers/${slug}`, apply: "#apply" }}
      />
      <ApplyForm
        slug={slug}
        company={company}
        posting={{ id: posting.id, version: posting.version }}
        form={posting.content.form}
        retentionDays={posting.retentionDays}
      />
    </main>
  );
}
