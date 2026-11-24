import { certificateService } from "@/modules/hris/certificates";
import { cardView, UNAVAILABLE } from "../../view";
import { IssuerForm } from "../forms";

export default async function IssuerPage() {
  const settings = await cardView((tx) => certificateService.settings(tx));
  if (!settings) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <section className="panel">
      <h2>발급기관·직인 설정</h2>
      <p className="alert">
        전사 HR만 설정할 수 있습니다. 개발/시험에는 합성 정보·시험용 직인만 사용하세요. 실제 직인
        사용 권한·보관/파기·법무 확인은 출시 전 별도입니다.
      </p>
      <p>
        직인 원본은 공개하지 않지만 PDF 수신자는 이미지를 추출할 수 있습니다. 교체는 새 발급에만
        적용합니다.
      </p>
      <IssuerForm settings={settings} />
    </section>
  );
}
