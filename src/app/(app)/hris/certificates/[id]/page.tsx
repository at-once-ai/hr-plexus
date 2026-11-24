import Link from "next/link";
import { CERTIFICATE_KINDS, certificateService } from "@/modules/hris/certificates";
import { ActionForm } from "../../../settings/forms";
import { cardView, UNAVAILABLE } from "../../view";
import { revokeCertificate } from "../actions";

export default async function CertificatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await cardView((tx) => certificateService.detail(tx, id));
  if (!data) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <section className="panel">
      <h2>{CERTIFICATE_KINDS[data.kind]}</h2>
      <p>발급번호: {data.id}</p>
      <p>
        발급일: {data.issuedOn} · 상태: {data.status === "issued" ? "유효" : "취소"}
      </p>
      <p>성명: {data.snapshot.name}</p>
      <p>
        근무기간: {data.snapshot.from} ~ {data.snapshot.to}
        {data.snapshot.employed ? " (현재 재직 중)" : ""}
      </p>
      <p>발급기관: {data.snapshot.issuer.name}</p>
      {data.status === "issued" && (
        <p>
          <a className="btn" href={`/api/certificates/${id}/download`}>
            발급 원본 PDF 받기
          </a>
        </p>
      )}
      {data.delegationReason && <p>대행 사유: {data.delegationReason}</p>}
      {data.revocationReason && <p>취소 사유: {data.revocationReason}</p>}
      <p>
        <Link href="/hris/certificates">발급·대장으로</Link>
      </p>
      {data.canRevoke && (
        <ActionForm
          action={revokeCertificate}
          submit="증명서 취소"
          variant="danger"
          confirm="취소 후 되돌릴 수 없으며 새 문서는 재발급해야 합니다."
        >
          <input type="hidden" name="id" value={id} />
          <label>
            취소 사유
            <textarea name="reason" required maxLength={2000} />
          </label>
        </ActionForm>
      )}
    </section>
  );
}
