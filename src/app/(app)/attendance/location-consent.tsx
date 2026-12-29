"use client";

import { LOCATION_NOTICE } from "@/modules/attendance/labels";
import { locationConsentAction } from "./actions";
import { useAttendanceForm } from "./use-form";

type Consent = "agreed" | "declined" | "paused" | "withdrawn" | null;
type Usage = { id: number; when: string; purpose: string; result: string };

const STATE: Record<Exclude<Consent, null>, string> = {
  agreed: "동의함",
  declined: "동의하지 않음",
  paused: "잠시 멈춤",
  withdrawn: "철회함",
};

export function LocationConsentPanel({
  consent,
  available,
  usages,
}: {
  consent: Consent;
  available: boolean;
  usages: Usage[];
}) {
  const { state, pending, form } = useAttendanceForm(locationConsentAction, { reset: false });
  return (
    <section className="panel" aria-labelledby="location-consent-title">
      <h2 id="location-consent-title">위치 확인 동의</h2>
      <p>
        <span className="badge">{consent ? STATE[consent] : "아직 정하지 않음"}</span>{" "}
        {consent === "agreed"
          ? "사업장 확인이 필요할 때만 현재 위치를 한 번 씁니다."
          : "위치를 쓰지 않습니다. 사업장 확인이 필요하면 사유를 적어 체크합니다."}
      </p>
      <ul>
        {LOCATION_NOTICE.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <form {...form} className="consent-actions">
        <div className="inline-row">
          {consent !== "agreed" && available && (
            <button type="submit" name="action" value="agreed" disabled={pending}>
              {consent === "paused" ? "다시 사용" : "동의"}
            </button>
          )}
          {consent === "agreed" && (
            <button
              type="submit"
              name="action"
              value="paused"
              className="secondary"
              disabled={pending}
            >
              잠시 멈춤
            </button>
          )}
          {(consent === "agreed" || consent === "paused") && (
            <button
              type="submit"
              name="action"
              value="withdrawn"
              className="secondary"
              disabled={pending}
            >
              철회하고 확인 기록 지우기
            </button>
          )}
        </div>
        {state.ok && (
          <p className="alert success" role="status">
            {state.ok}
          </p>
        )}
        {state.error && (
          <p className="alert danger" role="alert">
            {state.error}
          </p>
        )}
      </form>
      <details>
        <summary>
          내 위치 확인 기록 ({usages.length}건{usages.length >= 400 ? ", 최근 것만" : ""})
        </summary>
        {usages.length === 0 ? (
          <p className="empty">위치를 확인한 기록이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>일시</th>
                  <th>목적</th>
                  <th>결과</th>
                </tr>
              </thead>
              <tbody>
                {usages.map((usage) => (
                  <tr key={usage.id}>
                    <td className="nowrap">{usage.when}</td>
                    <td>{usage.purpose}</td>
                    <td>{usage.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </section>
  );
}
