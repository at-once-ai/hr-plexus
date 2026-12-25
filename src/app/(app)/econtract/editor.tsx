"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  type DraftTerms,
  type EmployeeOption,
  missingTerms,
  type SignerOption,
  TEXT,
  type TextKey,
} from "@/modules/econtract/client";
import { useLeaveWarning, useTask } from "../client-task";
import { contractApi } from "./api";

const EMPTY: DraftTerms = {
  ...(Object.fromEntries(Object.keys(TEXT).map((key) => [key, ""])) as Record<TextKey, string>),
  startDate: "",
  endDate: "",
  monthlyWage: null,
  wageConfirmed: false,
};
const HINTS: Partial<Record<TextKey, string>> = {
  workingHours: "예: 월~금 09:00~18:00, 주 40시간",
  restHours: "예: 12:00~13:00",
  holidays: "예: 매주 일요일, 근로자의 날, 관공서 공휴일",
  wageBreakdown: "예: 기본급, 고정 수당, 상여금과 각각의 계산 방법",
  paymentTerms: "예: 매월 25일, 본인 명의 계좌로 이체",
};
const field = (key: keyof DraftTerms) => `term-${key}`;

type Option = { id: string; name: string; empNo: string; disabled?: string };
function PersonPicker({
  title,
  hint,
  minLength,
  load,
  onSelect,
}: {
  title: string;
  hint: string;
  minLength: number;
  load: (query: string) => Promise<{ rows: Option[]; more: boolean }>;
  onSelect: (id: string) => void;
}) {
  const { busy, run, notice } = useTask();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ rows: Option[]; more: boolean } | null>(null);
  const [selected, setSelected] = useState<Option | null>(null);
  const others = result?.rows.filter((row) => row.id !== selected?.id) ?? [];
  // 다시 검색해도 고른 사람은 목록 맨 위에 남긴다.
  const rows = selected ? [selected, ...others] : others;
  return (
    <form
      className="panel"
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => setResult(await load(query)));
      }}
    >
      <h3>{title}</h3>
      <p className="muted">{hint}</p>
      <div className="contract-search">
        <label className="field">
          이름·사번
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            minLength={minLength}
            maxLength={100}
            required={minLength > 0}
            autoComplete="off"
          />
        </label>
        <button type="submit" className="secondary" disabled={busy}>
          검색
        </button>
      </div>
      {notice}
      {rows.length > 0 && (
        <fieldset>
          <legend>{title} 선택</legend>
          {rows.map((row) => (
            <label key={row.id} className="contract-person">
              <input
                type="radio"
                name="person"
                checked={selected?.id === row.id}
                disabled={Boolean(row.disabled)}
                onChange={() => {
                  setSelected(row);
                  onSelect(row.id);
                }}
              />
              {row.name} ({row.empNo}){row.disabled && ` · ${row.disabled}`}
            </label>
          ))}
        </fieldset>
      )}
      <p role="status" className="hint">
        {result &&
          (result.rows.length === 0
            ? "검색 결과가 없습니다."
            : result.more
              ? `${result.rows.length}명만 표시했습니다. 이름이나 사번으로 좁혀 검색하세요.`
              : `${result.rows.length}명을 찾았습니다.`)}
      </p>
    </form>
  );
}

export function ContractEditor({
  saved,
}: {
  saved?: { id: string; revision: number; terms: DraftTerms; employee: string; signer: string };
}) {
  const router = useRouter();
  const { busy: running, run, notice } = useTask();
  // 저장한 뒤 화면이 넘어갈 때까지 단추를 다시 켜지 않아 초안이 두 번 생기지 않는다.
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [terms, setTerms] = useState(saved?.terms ?? EMPTY);
  // 기간을 어느 쪽으로도 미리 정해 두지 않는다. HR이 직접 고른다.
  const [period, setPeriod] = useState<"open" | "fixed" | "">(
    saved?.terms.endDate === null ? "open" : saved?.terms.endDate ? "fixed" : "",
  );
  const [people, setPeople] = useState<EmployeeOption[]>([]);
  const [employee, setEmployee] = useState<EmployeeOption | null>(null);
  const [signer, setSigner] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  useLeaveWarning(dirty);
  const change = (patch: Partial<DraftTerms>) => {
    setDirty(true);
    setTerms((now) => ({ ...now, ...patch }));
  };
  const missing = missingTerms(terms);
  const same = Boolean(signer && employee?.userId === signer);
  const chosen = Boolean(saved || (employee?.userId && signer && !same));
  const save = () =>
    run(async () => {
      const { id } = await contractApi<{ id: string }>(
        saved ? "revise" : "create",
        saved
          ? { id: saved.id, expectedRevision: saved.revision, terms }
          : {
              employeeId: employee?.id,
              employeeUserId: employee?.userId,
              companySignerId: signer,
              terms,
            },
      );
      setDirty(false);
      setDone(true);
      router.push(`/econtract/${id}`);
    });
  const text = (key: TextKey) => {
    const [label, max] = TEXT[key];
    const props = {
      id: field(key),
      value: terms[key],
      maxLength: max,
      autoComplete: "off",
      "aria-describedby": HINTS[key] ? `${field(key)}-hint` : undefined,
      onChange: (event: { target: { value: string } }) =>
        change({
          [key]: event.target.value,
          // 임금 조건이 바뀌면 앞서 한 확인은 무효다.
          ...(key === "wageBreakdown" || key === "paymentTerms" ? { wageConfirmed: false } : {}),
        }),
    };
    return (
      <div className="field" key={key}>
        <label htmlFor={field(key)}>{label}</label>
        {max >= 1000 ? <textarea {...props} rows={3} /> : <input {...props} />}
        {HINTS[key] && (
          <p className="hint" id={`${field(key)}-hint`}>
            {HINTS[key]}
          </p>
        )}
      </div>
    );
  };
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>{saved ? "계약 고치기" : "새 계약 쓰기"}</h2>
          <p className="muted">
            다 채우지 않아도 초안으로 저장할 수 있습니다. 서명은 모두 채운 뒤 요청합니다.
          </p>
        </div>
        <a href={saved ? `/econtract/${saved.id}` : "/econtract"}>
          {saved ? "계약 보기" : "계약 목록"}
        </a>
      </div>
      {saved ? (
        <section className="panel">
          <h3>서명자</h3>
          <p>
            회사 서명자 {saved.signer} → 직원 {saved.employee}
          </p>
          <p className="hint">서명자를 바꾸려면 이 초안을 취소하고 새로 작성하세요.</p>
        </section>
      ) : (
        <div className="contract-people">
          <PersonPicker
            title="계약할 직원"
            hint="내 권한 범위의 재직·휴직자를 검색합니다. 비워 두고 검색하면 사번 순으로 나옵니다."
            minLength={0}
            load={async (query) => {
              const found = await contractApi<{ rows: EmployeeOption[]; more: boolean }>(
                "employees",
                { query },
              );
              setPeople((now) => [...now, ...found.rows]);
              return {
                more: found.more,
                rows: found.rows.map((row) => ({
                  ...row,
                  disabled: row.userId ? undefined : "쓸 수 있는 계정이 없어 고를 수 없음",
                })),
              };
            }}
            onSelect={(id) => {
              setDirty(true);
              setEmployee(people.findLast((row) => row.id === id) ?? null);
            }}
          />
          <PersonPicker
            title="회사 서명자"
            hint="회사를 대표해 먼저 서명할 사람입니다. 이름이나 사번을 두 글자 이상 입력하세요."
            minLength={2}
            load={async (query) => {
              const found = await contractApi<{ rows: SignerOption[]; more: boolean }>("signers", {
                query,
              });
              return { more: found.more, rows: found.rows.map((r) => ({ ...r, id: r.userId })) };
            }}
            onSelect={(id) => {
              setDirty(true);
              setSigner(id);
            }}
          />
        </div>
      )}
      <form
        className="contract-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="panel">
          <legend>당사자 정보</legend>
          {text("employerRepresentative")}
          {text("employerAddress")}
          {text("employeeAddress")}
        </fieldset>
        <fieldset className="panel">
          <legend>계약 기간과 근무 조건</legend>
          <div className="field">
            <label htmlFor={field("startDate")}>계약 시작일</label>
            <input
              type="date"
              id={field("startDate")}
              value={terms.startDate}
              onChange={(event) => change({ startDate: event.target.value })}
            />
          </div>
          <fieldset>
            <legend>계약 기간</legend>
            <label className="contract-person">
              <input
                type="radio"
                name="period"
                id={period === "fixed" ? undefined : field("endDate")}
                checked={period === "open"}
                onChange={() => {
                  setPeriod("open");
                  change({ endDate: null });
                }}
              />
              기간의 정함 없음
            </label>
            <label className="contract-person">
              <input
                type="radio"
                name="period"
                checked={period === "fixed"}
                onChange={() => {
                  setPeriod("fixed");
                  change({ endDate: "" });
                }}
              />
              종료일 있음
            </label>
            {period === "fixed" && (
              <div className="field">
                <label htmlFor={field("endDate")}>계약 종료일</label>
                <input
                  type="date"
                  id={field("endDate")}
                  min={terms.startDate || undefined}
                  value={terms.endDate ?? ""}
                  onChange={(event) => change({ endDate: event.target.value })}
                />
              </div>
            )}
          </fieldset>
          {text("workplace")}
          {text("duties")}
          {text("workingHours")}
          {text("restHours")}
          {text("holidays")}
          {text("annualLeave")}
        </fieldset>
        <fieldset className="panel">
          <legend>임금</legend>
          <div className="field">
            <label htmlFor={field("monthlyWage")}>월 임금(원)</label>
            <input
              id={field("monthlyWage")}
              inputMode="numeric"
              autoComplete="off"
              maxLength={13}
              value={terms.monthlyWage ?? ""}
              onChange={(event) => {
                const digits = event.target.value.replace(/\D/g, "");
                // 금액이 바뀌면 앞서 한 확인은 무효다.
                change({ monthlyWage: digits ? Number(digits) : null, wageConfirmed: false });
              }}
              aria-describedby="wage-note"
            />
            <p className="hint" id="wage-note">
              {terms.monthlyWage === null
                ? "숫자만 입력하세요."
                : `${terms.monthlyWage.toLocaleString("ko-KR")}원`}
            </p>
          </div>
          {text("wageBreakdown")}
          {text("paymentTerms")}
          <label className="consent">
            <input
              type="checkbox"
              id={field("wageConfirmed")}
              checked={terms.wageConfirmed}
              onChange={(event) => change({ wageConfirmed: event.target.checked })}
            />
            임금 금액과 조건을 직접 확인했습니다. 급여 시스템에서 가져온 값이 아닙니다.
          </label>
        </fieldset>
        <section className="panel" aria-labelledby="check-title">
          <h3 id="check-title">
            {missing.length ? `빠진 항목 ${missing.length}개` : "빠진 항목 없음"}
          </h3>
          {missing.length > 0 && (
            <ul className="contract-missing">
              {missing.map((item) => (
                <li key={item.key}>
                  <a href={`#${field(item.key)}`}>{item.label}</a>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">
            비어 있는 항목만 확인합니다. 내용이 법에 맞는지는 검토하지 않습니다.
          </p>
          {!chosen && (
            <p id="people-note">
              {same
                ? "직원과 회사 서명자는 서로 다른 사람이어야 합니다."
                : "계약할 직원과 회사 서명자를 먼저 고르세요."}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || !chosen}
            aria-describedby={chosen ? undefined : "people-note"}
          >
            초안 저장
          </button>
          {notice}
        </section>
      </form>
    </>
  );
}
