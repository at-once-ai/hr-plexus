"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  BULK_FILE_MB,
  BULK_MAX,
  type BulkCheck,
  CONSENT_HR_NOTICE,
  type Content,
  defaults,
  displayValue,
  fillable,
  hasMoney,
  isConsentKind,
  isPerformanceDbKind,
  isSoloKind,
  type Kind,
  PERFORMANCE_DB_NOTICE,
  personLabel,
  REQUEST_DAYS,
  type SignerOption,
} from "@/modules/econtract/client";
import { useHeadingFocus, useLeaveWarning, useTask } from "../../client-task";
import { fieldId } from "../field-id";
import { FieldInput } from "../field-input";
import { ContractPaper } from "../paper";
import { SignerPicker } from "../signer-picker";

type TemplateInfo = {
  id: string | null;
  kind: Kind;
  revision: number;
  name: string;
  content: Content;
};
const SHOWN = 50;
async function send<T>(step: "check" | "request", file: File, options: object): Promise<T> {
  const form = new FormData();
  form.set("file", file);
  form.set("options", JSON.stringify(options));
  let response: Response;
  let data: { error?: unknown; result?: unknown };
  try {
    response = await fetch(`/api/econtract/bulk/${step}`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      body: form,
    });
    data = await response.json();
  } catch {
    throw new Error(
      step === "check"
        ? "파일을 보내지 못했습니다. 엑셀에서 파일을 고쳤다면 저장하고 닫은 뒤 다시 고르세요."
        : "처리 결과를 확인하지 못했습니다. 이미 등록됐을 수 있으니 계약 목록에서 확인한 뒤 다시 시도하세요.",
    );
  }
  if (!response.ok)
    throw new Error(typeof data.error === "string" ? data.error : "처리하지 못했습니다.");
  return data.result as T;
}

export function BulkForm({ template }: { template: TemplateInfo }) {
  const router = useRouter();
  const checking = useTask();
  const requesting = useTask();
  const [done, setDone] = useState(false);
  const busy = checking.busy || requesting.busy || done;
  const { content } = template;
  const solo = isSoloKind(template.kind);
  const consent = isConsentKind(template.kind);
  const perfDb = isPerformanceDbKind(template.kind);
  const fields = fillable(content, template.kind);
  const shared = fields.filter((f) => f.type !== "money");
  const [common, setCommon] = useState<Record<string, string>>(() => {
    const { values } = defaults(content, template.kind);
    return Object.fromEntries(shared.map((f) => [f.name, values[f.name] ?? ""]));
  });
  const [signer, setSigner] = useState<SignerOption | null>(null);
  const [signerName, setSignerName] = useState("");
  const [days, setDays] = useState(String(REQUEST_DAYS.default));
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<BulkCheck | null>(null);
  const [chosen, setChosen] = useState(0);
  const [amounts, setAmounts] = useState(false);
  const [duplicates, setDuplicates] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const heading = useHeadingFocus(result !== null);
  useLeaveWarning(Boolean(file) && !done);
  // 무엇이든 바꾸면 앞서 한 검사와 확인은 무효다.
  const change = <T,>(set: (value: T) => void) => {
    return (value: T) => {
      setResult(null);
      setAmounts(false);
      setDuplicates(false);
      set(value);
    };
  };
  const options = {
    template: { id: template.id, kind: template.kind, revision: template.revision },
    companySignerId: solo ? null : signer?.userId,
    companySignerName: solo || signer?.name ? null : signerName,
    common,
    days: Number(days),
  };
  const missing = [
    !solo && !signer && "회사 서명자",
    !solo && signer && !signer.name && !signerName.trim() && "회사 서명자 이름",
    !file && "엑셀 파일",
  ].filter(Boolean);
  const rows = result?.ok ? result.rows : [];
  const open = rows.filter((row) => row.open);
  const row = rows[chosen];
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>여러 명을 한 번에 등록</h2>
          <p className="muted">
            {template.name} · {BULK_MAX}명까지. 한 줄이라도 틀리면 아무것도 등록하지 않습니다.
          </p>
        </div>
        <a href="/econtract/bulk">다른 서식 고르기</a>
      </div>
      {consent && <p className="alert">{CONSENT_HR_NOTICE}</p>}
      {perfDb && <p className="alert warning">{PERFORMANCE_DB_NOTICE}</p>}

      <section className="panel" aria-labelledby="step-1">
        <h3 id="step-1">1. 엑셀 양식 받기</h3>
        <p>
          양식을 내려받아 한 줄에 한 명씩 적으세요. 직원은 <strong>사번과 이름</strong>으로
          찾습니다.
        </p>
        <a
          className="btn secondary"
          href={`/api/econtract/bulk/template?template=${template.id ?? template.kind}`}
          download
        >
          엑셀 양식 내려받기
        </a>
      </section>

      <fieldset className="panel contract-form">
        <legend>2. 모두 같은 내용</legend>
        <p className="muted">
          엑셀에서 비운 칸에 들어갑니다. 여기 적은 내용은 엑셀에 다시 적지 않아도 됩니다. 사람마다
          다른 칸은 비워 두세요.
        </p>
        <div className="contract-common">
          {shared.map((field) => (
            <FieldInput
              key={field.name}
              id={fieldId(content, field.name, template.kind)}
              label={field.required ? field.name : `${field.name} (선택)`}
              field={field}
              value={common[field.name] ?? ""}
              onChange={change((value: string) =>
                setCommon((now) => ({ ...now, [field.name]: value })),
              )}
            />
          ))}
        </div>
        {hasMoney(content) && (
          <p className="hint">금액은 여기서 채우지 않습니다. 엑셀에 사람마다 적으세요.</p>
        )}
      </fieldset>

      <div className="contract-people">
        {!solo && (
          <SignerPicker
            signer={signer}
            name={signerName}
            onSelect={change(setSigner)}
            onName={change(setSignerName)}
          />
        )}
        <section className="panel" aria-labelledby="step-days">
          <h3 id="step-days">서명 기한</h3>
          <label className="field">
            서명 기한(일)
            <input
              type="number"
              min={REQUEST_DAYS.min}
              max={REQUEST_DAYS.max}
              step={1}
              value={days}
              onChange={(event) => change(setDays)(event.target.value)}
              aria-describedby="days-note"
            />
          </label>
          <p className="hint" id="days-note">
            {REQUEST_DAYS.min}~{REQUEST_DAYS.max}일. 내일부터 셉니다.{" "}
            {solo
              ? "직원이 이 안에 서명해야 합니다."
              : "회사 서명자와 직원이 모두 이 안에 서명해야 합니다."}
          </p>
          {!solo && (
            <p className="hint">
              일괄 등록에서는 요청하는 사람(나)이 회사 서명자가 될 수 없습니다. 금액을 한 번 더
              확인하기 위해서입니다.
            </p>
          )}
        </section>
      </div>

      <form
        method="post"
        className="panel form"
        aria-labelledby="step-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!file) return;
          setResult(null);
          void checking.run(async () => {
            setResult(await send<BulkCheck>("check", file, options));
            setChosen(0);
            setAmounts(false);
            setDuplicates(false);
          });
        }}
      >
        <h3 id="step-3">3. 파일 올리고 검사하기</h3>
        <div className="field">
          <label htmlFor="bulk-file">채운 엑셀 파일</label>
          <input
            ref={input}
            id="bulk-file"
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={busy}
            onChange={(event) => change(setFile)(event.target.files?.[0] ?? null)}
          />
          <p className="hint">
            {BULK_FILE_MB}MB까지. 검사할 때는 아무것도 등록하지 않으며, 올린 파일은 보관하지
            않습니다.
          </p>
        </div>
        {missing.length > 0 && <p id="check-note">먼저 할 일: {missing.join(", ")}</p>}
        <button
          type="submit"
          disabled={busy || missing.length > 0}
          aria-describedby={missing.length ? "check-note" : undefined}
        >
          검사하기
        </button>
        {checking.notice}
      </form>

      {result && !result.ok && (
        <section className="alert danger" aria-labelledby="problem-title">
          <h3 id="problem-title" ref={heading} tabIndex={-1}>
            고칠 곳 {result.problems.length}개
          </h3>
          <p>등록한 계약은 없습니다. 엑셀을 고쳐 저장한 뒤 파일을 다시 골라 검사하세요.</p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">엑셀 행</th>
                  <th scope="col">열</th>
                  <th scope="col">고칠 내용</th>
                </tr>
              </thead>
              <tbody>
                {result.problems.slice(0, SHOWN).map((p, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 같은 칸에 문제가 둘일 수 있다.
                  <tr key={i}>
                    <td className="nowrap">{p.row ? `${p.row}행` : "-"}</td>
                    <td className="nowrap">{p.column ?? "-"}</td>
                    <td>{p.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {result.problems.length > SHOWN && (
            <p>처음 {SHOWN}개만 표시했습니다. 고친 뒤 다시 검사하면 나머지가 보입니다.</p>
          )}
        </section>
      )}

      {result?.ok && row && (
        <section aria-labelledby="ready-title">
          <h3 id="ready-title" ref={heading} tabIndex={-1}>
            4. {rows.length}명 확인하고 요청하기
          </h3>
          <p className="muted">
            아직 등록하지 않았습니다. 이름을 누르면 그 사람의 계약서를 볼 수 있습니다.
          </p>
          <div className="contract-split">
            <section
              className="table-wrap contract-list bulk-list"
              aria-label="등록할 직원"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: 긴 표를 키보드로 스크롤할 수 있어야 한다.
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">행</th>
                    <th scope="col">직원</th>
                    {fields
                      .filter((f) => f.type === "money")
                      .map((f) => (
                        <th key={f.name} scope="col">
                          {f.name}
                        </th>
                      ))}
                    <th scope="col">확인</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((item, i) => (
                    <tr key={item.row} aria-current={i === chosen || undefined}>
                      <td>{item.row}</td>
                      <td className="nowrap">
                        <button
                          type="button"
                          className="secondary small"
                          aria-pressed={i === chosen}
                          onClick={() => setChosen(i)}
                        >
                          {personLabel(item.system["직원 이름"], item.system.사번)}
                        </button>
                      </td>
                      {fields
                        .filter((f) => f.type === "money")
                        .map((f) => (
                          <td key={f.name} className="nowrap num">
                            {displayValue("money", item.values[f.name] ?? "") || "-"}
                          </td>
                        ))}
                      <td>
                        {item.open ? <span className="badge warning">진행 중 계약 있음</span> : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section
              className="contract-preview"
              aria-label="계약서 미리보기"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: 긴 본문을 키보드로 스크롤할 수 있어야 한다.
              tabIndex={0}
            >
              <ContractPaper
                title={`${template.name} · ${row.system["직원 이름"]}`}
                content={content}
                kind={template.kind}
                values={{ ...row.system, ...row.values }}
              />
            </section>
          </div>
          <form
            method="post"
            className="panel form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!file) return;
              void requesting.run(async () => {
                const { id } = await send<{ id: string }>("request", file, {
                  ...options,
                  digest: result.digest,
                  amounts,
                  duplicates,
                });
                setDone(true);
                router.push(`/econtract/batch/${id}`);
              });
            }}
          >
            {open.length > 0 && (
              <label className="consent">
                <input
                  type="checkbox"
                  required
                  checked={duplicates}
                  onChange={(event) => setDuplicates(event.target.checked)}
                />
                같은 종류의 초안이나 서명 대기 계약이 이미 있는 직원 {open.length}명(
                {open
                  .slice(0, 5)
                  .map((r) => r.system["직원 이름"])
                  .join(", ")}
                {open.length > 5 && " 등"})에게 새 계약을 하나 더 보냅니다.
              </label>
            )}
            <label className="consent">
              <input
                type="checkbox"
                required
                checked={amounts}
                onChange={(event) => setAmounts(event.target.checked)}
              />
              {rows.length}명의 내용{hasMoney(content) && "과 금액"}을 직접 확인했습니다.
            </label>
            <p>
              {solo
                ? "회사 서명 없이 직원에게 바로 서명 요청을 보냅니다. 요청하면 내용과 기한이 고정됩니다."
                : `${signer?.name ?? signerName}(회사)이 먼저 한 번에 서명한 뒤 직원이 각자 서명합니다. 요청하면 내용·서명자·기한이 고정됩니다.`}
            </p>
            <button type="submit" disabled={busy}>
              {rows.length}명에게 서명 요청
            </button>
            {requesting.notice}
          </form>
        </section>
      )}
    </>
  );
}
