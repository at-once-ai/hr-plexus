import { requirePermission } from "@/modules/auth";
import { recordCards, SECTIONS } from "@/modules/hris";
import { cardAction } from "../../hris/actions";
import { cardView, UNAVAILABLE } from "../../hris/view";
import { ActionForm } from "../forms";

export default async function CardSettingsPage() {
  const settings = await cardView(async (tx) => {
    await requirePermission(tx, "admin", { action: "record.settings_view" });
    return recordCards.settings(tx);
  });
  if (!settings) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <section className="panel">
      <h1>인사기록카드 수집 항목</h1>
      <p className="alert">
        초기에는 모두 꺼져 있습니다. 실제 수집은 법적 근거·고지·보관/파기·운영 키 책임 확정 후에만
        시작하세요. 항목을 꺼도 이전 데이터는 파기되지 않습니다.
      </p>
      <ActionForm
        action={cardAction}
        submit="설정 저장"
        confirm="수집·보관 기준과 변경 항목을 확인했습니다."
      >
        <input type="hidden" name="action" value="settings" />
        <input type="hidden" name="version" value={settings.version} />
        {Object.entries(SECTIONS).map(([section, def]) => (
          <fieldset key={section}>
            <legend>{def.label}</legend>
            <div className="options">
              {Object.entries(def.fields).map(([field, label]) => (
                <label key={field}>
                  <input
                    type="checkbox"
                    name={`${section}.${field}`}
                    defaultChecked={settings.enabled[`${section}.${field}`]}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </ActionForm>
    </section>
  );
}
