"use client";

import { useEffect, useMemo, useState } from "react";
import type { Staff } from "@/modules/ats";
import { staffListAction } from "./actions";

const words = (text: string) =>
  text
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
// 이름과 부서만 견준다. 쉼표로 여러 명을 한 번에 찾는다(N9).
const hits = (person: Staff, list: string[]) =>
  list.some((w) => person.name.includes(w) || person.org.includes(w));

function Marked({ text, found }: { text: string; found: string[] }) {
  const word = found.find((w) => text.includes(w));
  if (!word) return text;
  const at = text.indexOf(word);
  return (
    <>
      {text.slice(0, at)}
      <mark>{word}</mark>
      {text.slice(at + word.length)}
    </>
  );
}

export type Picked = { id: string; name: string; away?: boolean };

// 부서별 직원 목록에서 면접관을 고른다(M3). 고른 사람은 userId 칸으로 함께 보낸다.
export function StaffPicker({
  initial = [],
  hide = [],
  max,
}: {
  initial?: Picked[];
  // 이미 면접관이라 보이지 않을 사람
  hide?: string[];
  // 1이면 한 명만 고른다
  max: number;
}) {
  const [staff, setStaff] = useState<Staff[] | null>(null);
  const [failed, setFailed] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState(() => initial.map((x) => x.id));
  const [org, setOrg] = useState("");
  const [query, setQuery] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt는 다시 불러오기 단추로만 바뀐다
  useEffect(() => {
    let stale = false;
    setFailed("");
    staffListAction()
      .catch(() => ({ error: "직원 목록을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요." }))
      .then((result) => {
        if (stale) return;
        if ("staff" in result) setStaff(result.staff);
        else setFailed(result.error);
      });
    return () => {
      stale = true;
    };
  }, [attempt]);
  const orgs = useMemo(() => {
    const count = new Map<string, number>();
    for (const x of staff ?? []) count.set(x.org, (count.get(x.org) ?? 0) + 1);
    return [...count].sort(([a], [b]) => a.localeCompare(b, "ko"));
  }, [staff]);
  if (failed) {
    return (
      <div>
        <p className="alert danger" role="alert">
          {failed}
        </p>
        <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>
          다시 불러오기
        </button>
      </div>
    );
  }
  if (!staff) {
    return (
      <p className="muted" role="status">
        직원 목록을 불러오는 중…
      </p>
    );
  }
  const found = words(query);
  const list = staff.filter(
    (x) => !hide.includes(x.id) && (found.length > 0 ? hits(x, found) : !org || x.org === org),
  );
  // 지금 쉬는 면접관은 직원 목록에 없지만, 저장할 때 말없이 빠지지 않게 함께 보인다.
  const chosen = picked.flatMap((id) => {
    const person = staff.find((x) => x.id === id);
    if (person) return { id, name: person.name, note: person.org };
    const away = initial.find((x) => x.id === id);
    return away ? { id, name: away.name, note: "지금 볼 수 없음" } : [];
  });
  const toggle = (id: string) =>
    setPicked(
      picked.includes(id) ? picked.filter((x) => x !== id) : max === 1 ? [id] : [...picked, id],
    );
  const missing = found.filter((w) => !staff.some((x) => hits(x, [w])));
  return (
    <div className="staff-picker">
      {chosen.map((x) => (
        <input key={x.id} type="hidden" name="userId" value={x.id} />
      ))}
      <div className="staff-search">
        <label>
          이름이나 부서로 찾기
          <input
            type="search"
            value={query}
            maxLength={200}
            autoComplete="off"
            placeholder={max === 1 ? "예: 김민준" : "여러 명은 쉼표로: 김민준, 이서연"}
            onChange={(e) => setQuery(e.target.value)}
            // 찾다가 Enter를 눌러도 저장되지 않게 한다.
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        </label>
        <label>
          부서
          <select value={org} disabled={found.length > 0} onChange={(e) => setOrg(e.target.value)}>
            <option value="">전체({staff.length}명)</option>
            {orgs.map(([name, n]) => (
              <option key={name} value={name}>
                {name}({n}명)
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="picked" role="status">
        <strong>고른 면접관 {chosen.length}명</strong>
        {chosen.map((x) => (
          <span key={x.id} className="tag">
            {x.name} <span className="muted">{x.note}</span>
            <button type="button" aria-label={`${x.name} 빼기`} onClick={() => toggle(x.id)}>
              ×
            </button>
          </span>
        ))}
      </div>
      {missing.length > 0 ? (
        <p className="field-help">"{missing.join('", "')}"은(는) 찾지 못했습니다.</p>
      ) : null}
      <ul className="staff-list" aria-label="직원">
        {list.map((x) => (
          <li key={x.id}>
            <label>
              <input
                type={max === 1 ? "radio" : "checkbox"}
                checked={picked.includes(x.id)}
                disabled={max > 1 && !picked.includes(x.id) && picked.length >= max}
                onChange={() => toggle(x.id)}
              />
              <span>
                <strong>
                  <Marked text={x.name} found={found} />
                </strong>{" "}
                <span className="muted">
                  <Marked text={x.org} found={found} />
                  {x.duty ? ` · ${x.duty}` : ""}
                </span>
              </span>
            </label>
          </li>
        ))}
        {list.length === 0 ? <li className="muted">찾는 직원이 없습니다.</li> : null}
      </ul>
      <p className="field-help">
        재직 중이고 계정이 있는 직원만 보입니다.
        {max > 1 ? ` ${max}명까지 고를 수 있습니다.` : ""}
      </p>
    </div>
  );
}
