import { careerMetadata, loadCareer } from "../load";
import { ConfirmForm } from "./confirm-form";

export const dynamic = "force-dynamic";
export const metadata = careerMetadata("이메일 확인");

export default async function ConfirmPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const company = await loadCareer((intake) => intake.company(slug));
  return (
    <main className="page sign-page">
      <h1>{company} 지원자 이메일 확인</h1>
      <section className="panel" aria-label="이메일 확인">
        <ConfirmForm slug={slug} />
      </section>
    </main>
  );
}
