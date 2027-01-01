import { careerMetadata } from "../careers/[slug]/load";
import { TimesForm } from "./times-form";

export const dynamic = "force-dynamic";
export const metadata = careerMetadata("면접 시간");

// 지원자가 메일 링크로 여는 화면(PRD 5.2 T4). 링크 값은 # 뒤에 있어 서버 기록에 남지 않는다.
export default function InterviewTimesPage() {
  return (
    <main className="page sign-page">
      <h1>면접 시간</h1>
      <section className="panel" aria-label="면접 시간">
        <TimesForm />
      </section>
    </main>
  );
}
