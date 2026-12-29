"use client";

import { useRef, useState } from "react";
import type { AttendanceSettingsDto } from "@/modules/attendance";

const MAX = 20;
type Row = { key: number; id?: string; name: string; lat: string; lng: string; radius: string };

// 사업장 위치를 한 줄에 한 곳씩 적는다. 서버에는 기존과 같은 JSON으로 보내고 서버가 다시 검사한다.
export function LocationFields({
  initial,
}: {
  initial: AttendanceSettingsDto["allowedLocations"];
}) {
  const next = useRef(initial.length);
  const [rows, setRows] = useState<Row[]>(() =>
    initial.map((loc, key) => ({
      key,
      id: loc.id,
      name: loc.name,
      lat: String(loc.lat),
      lng: String(loc.lng),
      radius: String(loc.radiusMeters),
    })),
  );
  const patch = (key: number, value: Partial<Row>) =>
    setRows((now) => now.map((row) => (row.key === key ? { ...row, ...value } : row)));
  const json = JSON.stringify(
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      lat: Number(row.lat),
      lng: Number(row.lng),
      radiusMeters: Number(row.radius),
    })),
  );
  return (
    <div className="entry-list">
      <input type="hidden" name="allowedLocationsJson" value={json} />
      {rows.length === 0 && <p className="muted">등록한 사업장이 없습니다.</p>}
      {rows.map((row, index) => (
        // biome-ignore lint/a11y/useSemanticElements: 큰 fieldset 안의 한 줄 묶음
        <div className="entry" role="group" aria-label={`사업장 ${index + 1}`} key={row.key}>
          <label>
            사업장 이름
            <input
              value={row.name}
              onChange={(e) => patch(row.key, { name: e.target.value })}
              maxLength={60}
              placeholder="예: 본사"
              required
            />
          </label>
          <label>
            위도
            <input
              type="number"
              step="any"
              min={-90}
              max={90}
              value={row.lat}
              onChange={(e) => patch(row.key, { lat: e.target.value })}
              placeholder="예: 37.5012"
              required
            />
          </label>
          <label>
            경도
            <input
              type="number"
              step="any"
              min={-180}
              max={180}
              value={row.lng}
              onChange={(e) => patch(row.key, { lng: e.target.value })}
              placeholder="예: 127.0396"
              required
            />
          </label>
          <label>
            허용 반경(m)
            <input
              type="number"
              min={20}
              max={5000}
              value={row.radius}
              onChange={(e) => patch(row.key, { radius: e.target.value })}
              required
            />
          </label>
          <button
            type="button"
            className="secondary"
            aria-label={`${row.name || `사업장 ${index + 1}`} 삭제`}
            onClick={() => setRows((now) => now.filter((item) => item.key !== row.key))}
          >
            삭제
          </button>
        </div>
      ))}
      <button
        type="button"
        className="secondary"
        disabled={rows.length >= MAX}
        onClick={() => {
          const key = next.current++;
          setRows((now) => [...now, { key, name: "", lat: "", lng: "", radius: "1000" }]);
        }}
      >
        사업장 추가
      </button>
      <p className="field-help">
        위도·경도는 지도 서비스에서 사업장 위치를 찾아 복사합니다. 반경은 20~5,000m(1km는 1000),
        최대 {MAX}곳까지 등록합니다.
      </p>
    </div>
  );
}
