import Link from "next/link";
import { EMPLOYMENT_TYPES } from "@/modules/ats/client";
import { BrandScope } from "../../career-brand";
import { CareerHead } from "../../career-view";
import { careerMetadata, loadCareer } from "./load";
import { logoUrl } from "./pictures";

export const dynamic = "force-dynamic";
export const metadata = careerMetadata("채용 공고");

export default async function CareerPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { company, brand, postings } = await loadCareer((intake) => intake.page(slug));
  return (
    <main className="page career-page">
      <p className="alert warning">시험용 채용 페이지입니다. 실제 개인정보를 입력하지 마세요.</p>
      <BrandScope color={brand.color} className="career-view">
        <CareerHead company={company} logo={logoUrl(slug, brand)} />
        <div className="career-band">
          <h1 className="career-title">{company} 채용</h1>
        </div>
        <section className="career-open" aria-labelledby="open-heading">
          <h2 id="open-heading">접수 중인 공고</h2>
          {postings.length === 0 ? (
            <p className="empty">지금 접수 중인 공고가 없습니다.</p>
          ) : (
            <ul className="career-list">
              {postings.map((p) => (
                <li key={p.id}>
                  <Link href={`/careers/${slug}/${p.id}`}>{p.title}</Link>
                  {p.tagline ? <span>{p.tagline}</span> : null}
                  <span className="muted">
                    {EMPLOYMENT_TYPES[p.employmentType]} · {p.workLocation} ·{" "}
                    {p.closesOn ? `${p.closesOn}까지` : "채용할 때까지"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </BrandScope>
    </main>
  );
}
