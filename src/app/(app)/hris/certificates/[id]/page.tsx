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
      <dl className="facts">
        <dt>상태</dt>
        <dd>
          <span className={data.status === "issued" ? "badge success" : "badge"}>
            {data.status === "issued" ? "유효" : "취소"}
          </span>
        </dd>
        <dt>성명</dt>
        <dd>{data.snapshot.name}</dd>
        <dt>근무기간</dt>
        <dd>
          {data.snapshot.from} ~ {data.snapshot.to}
          {data.snapshot.employed ? " (현재 재직 중)" : ""}
        </dd>
        <dt>발급기관</dt>
        <dd>{data.snapshot.issuer.name}</dd>
        <dt>발급일</dt>
        <dd>{data.issuedOn}</dd>
        <dt>발급번호</dt>
        <dd>{data.id}</dd>
        {data.delegationReason && (
          <>
            <dt>대신 발급한 사유</dt>
            <dd>{data.delegationReason}</dd>
          </>
        )}
        {data.revocationReason && (
          <>
            <dt>취소 사유</dt>
            <dd>{data.revocationReason}</dd>
          </>
        )}
      </dl>
      {data.status === "issued" && (
        <p>
          <a className="btn" href={`/api/certificates/${id}/download`}>
            발급 원본 PDF 받기
          </a>
        </p>
      )}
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
            <textarea name="reason" rows={3} required maxLength={2000} />
          </label>
        </ActionForm>
      )}
    </section>
  );
}
