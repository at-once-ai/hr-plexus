import Link from "next/link";
import { PostingBody } from "../../../posting-body";
import { careerMetadata, loadCareer } from "../load";
import { ApplyForm } from "./apply-form";

export const dynamic = "force-dynamic";
export const metadata = careerMetadata("채용 공고");

export default async function CareerPostingPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const { company, posting } = await loadCareer((intake) => intake.posting(slug, id));
  return (
    <main className="page sign-page">
      <p>
        <Link href={`/careers/${slug}`}>← {company} 채용 공고</Link>
      </p>
      <h1>{posting.content.title}</h1>
      <p className="alert warning">시험용 채용 페이지입니다. 실제 개인정보를 입력하지 마세요.</p>
      <p>
        <a className="btn" href="#apply">
          지원서 쓰기
        </a>
      </p>
      <section className="panel" aria-label="공고 내용">
        <PostingBody content={posting.content} retentionDays={posting.retentionDays} />
      </section>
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
