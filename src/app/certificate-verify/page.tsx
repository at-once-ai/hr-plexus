import type { Metadata } from "next";
import { VerifyForm } from "./verify-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "증명서 진위 확인",
  robots: { index: false, follow: false },
};
export default function CertificateVerifyPage() {
  return (
    <main className="page">
      <section className="panel">
        <h1>증명서 진위 확인</h1>
        <p>
          확인 번호로 등록·취소 상태만 확인합니다. 원본 PDF를 함께 선택하면 브라우저에서 파일 해시를
          계산해 발급 원본과 일치하는지 확인합니다. 파일은 서버로 전송하지 않습니다.
        </p>
        <p>
          이름·근무기간·소속·PDF 내용은 공개하지 않습니다. 스캔·인쇄·다시 저장한 파일은 원본과 다를
          수 있습니다. 확인 결과는 법적 효력이나 위조 여부의 판정이 아닙니다.
        </p>
        <VerifyForm />
      </section>
    </main>
  );
}
