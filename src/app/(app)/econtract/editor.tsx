"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  CONFIRM,
  type Content,
  defaults,
  type EmployeeOption,
  type Filled,
  fillable,
  hasMoney,
  type Kind,
  missingFields,
  personLabel,
  type SignerOption,
} from "@/modules/econtract/client";
import { useLeaveWarning, useTask } from "../client-task";
import { contractApi } from "./api";
import { fieldId } from "./field-id";
import { FieldInput } from "./field-input";
import { ContractPaper } from "./paper";
import { PersonPicker } from "./person-picker";

type TemplateInfo = {
  id: string | null;
  kind: Kind;
  revision: number;
  name: string;
  content: Content;
};
export function ContractEditor({
  template,
  system,
  saved,
}: {
  template: TemplateInfo;
  // 서버가 채우는 칸의 값. 새 계약에서는 사람을 고르면 이름과 사번을 미리 보여 준다.
  system: Record<string, string>;
  saved?: {
    id: string;
    revision: number;
    filled: Filled;
    employee: string;
    signer: string;
    legacy?: true;
  };
}) {
  const router = useRouter();
  const { content } = template;
  const { busy: running, run, notice } = useTask();
  // 저장한 뒤 화면이 넘어갈 때까지 단추를 다시 켜지 않아 초안이 두 번 생기지 않는다.
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [filled, setFilled] = useState<Filled>(saved?.filled ?? defaults(content));
  const [employee, setEmployee] = useState<EmployeeOption | null>(null);
  const [signer, setSigner] = useState<SignerOption | null>(null);
  const [signerName, setSignerName] = useState("");
  const [dirty, setDirty] = useState(false);
  useLeaveWarning(dirty);
  // 빠진 항목 링크로 들어오면 그 칸에서 시작한다.
  useEffect(() => {
    document.getElementById(window.location.hash.slice(1))?.focus();
  }, []);

  const fields = fillable(content);
  const missing = missingFields(content, filled);
  const same = Boolean(signer && employee?.userId === signer.userId);
  const problem = saved
    ? ""
    : same
      ? "직원과 회사 서명자는 서로 다른 사람이어야 합니다."
      : !employee?.userId || !signer
        ? "계약할 직원과 회사 서명자를 먼저 고르세요."
        : !signer.name && !signerName.trim()
          ? "회사 서명자의 이름을 적으세요."
          : "";
  const shown = {
    ...system,
    ...(employee && { "직원 이름": employee.name, 사번: employee.empNo }),
    ...(signer && { "회사 서명자": signer.name ?? signerName }),
    ...filled.values,
  };
  const save = () =>
    run(async () => {
      const { id } = await contractApi<{ id: string }>(
        saved ? "revise" : "create",
        saved
          ? { id: saved.id, expectedRevision: saved.revision, content: filled }
          : {
              employeeId: employee?.id,
              employeeUserId: employee?.userId,
              companySignerId: signer?.userId,
              companySignerName: signer?.name ? null : signerName,
              template: { id: template.id, kind: template.kind, revision: template.revision },
              content: filled,
            },
      );
      setDirty(false);
      setDone(true);
      router.push(`/econtract/${id}`);
    });
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>{saved ? "계약 고치기" : "새 계약 쓰기"}</h2>
          <p className="muted">
            {template.name} · 칸만 채우면 계약서에 바로 들어갑니다. 다 채우지 않아도 초안으로 저장할
            수 있습니다.
          </p>
        </div>
        <a href={saved ? `/econtract/${saved.id}` : "/econtract/new"}>
          {saved ? "계약 보기" : "다른 서식 고르기"}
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
          <PersonPicker<EmployeeOption & { label: string; disabled?: string }>
            title="계약할 직원"
            hint="내 권한 범위의 재직·휴직자를 검색합니다. 비워 두고 검색하면 사번 순으로 나옵니다."
            inputLabel="이름·사번"
            minLength={0}
            load={async (query) => {
              const found = await contractApi<{ rows: EmployeeOption[]; more: boolean }>(
                "employees",
                { query },
              );
              return {
                more: found.more,
                rows: found.rows.map((row) => ({
                  ...row,
                  label: personLabel(row.name, row.empNo),
                  disabled: row.userId ? undefined : "쓸 수 있는 계정이 없어 고를 수 없음",
                })),
              };
            }}
            onSelect={(row) => {
              setDirty(true);
              setEmployee(row);
            }}
          />
          <PersonPicker<SignerOption & { id: string; label: string }>
            title="회사 서명자"
            hint="회사를 대표해 먼저 서명할 사람입니다. 사원으로 등록되지 않은 대표 등은 로그인 이메일을 전부 입력해 찾으세요."
            inputLabel="이름·사번 또는 이메일 전체"
            minLength={2}
            load={async (query) => {
              const found = await contractApi<{ rows: SignerOption[]; more: boolean }>("signers", {
                query,
              });
              return {
                more: found.more,
                rows: found.rows.map((row) => ({
                  ...row,
                  id: row.userId,
                  label:
                    personLabel(row.name, row.empNo) ||
                    `사원으로 등록되지 않은 계정 (${query.trim()})`,
                })),
              };
            }}
            onSelect={(row) => {
              setDirty(true);
              setSigner(row);
              // 앞서 고른 사람의 이름이 남지 않게 한다.
              if (row.userId !== signer?.userId) setSignerName("");
            }}
          >
            {signer && !signer.name && (
              <div className="field">
                <label htmlFor="signer-name">회사 서명자 이름</label>
                <input
                  id="signer-name"
                  value={signerName}
                  maxLength={80}
                  autoComplete="off"
                  onChange={(event) => setSignerName(event.target.value)}
                />
              </div>
            )}
          </PersonPicker>
        </div>
      )}
      <div className="contract-split">
        <form
          className="contract-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset className="panel">
            <legend>바뀌는 내용</legend>
            {fields.map((field) => (
              <FieldInput
                key={field.name}
                id={fieldId(content, field.name)}
                label={field.required ? field.name : `${field.name} (선택)`}
                field={field}
                value={filled.values[field.name] ?? ""}
                onChange={(value) => {
                  setDirty(true);
                  setFilled((now) => ({
                    values: { ...now.values, [field.name]: value },
                    // 금액이 바뀌면 앞서 한 확인은 무효다.
                    confirmed: field.type === "money" ? false : now.confirmed,
                  }));
                }}
              />
            ))}
            {hasMoney(content) && (
              <label className="consent">
                <input
                  type="checkbox"
                  id={fieldId(content, CONFIRM)}
                  checked={filled.confirmed}
                  onChange={(event) => {
                    const { checked } = event.target;
                    setDirty(true);
                    setFilled((now) => ({ ...now, confirmed: checked }));
                  }}
                />
                금액을 직접 확인했습니다. 급여 시스템에서 가져온 값이 아닙니다.
              </label>
            )}
          </fieldset>
          <section className="panel" aria-labelledby="check-title">
            <h3 id="check-title">
              {missing.length ? `빠진 항목 ${missing.length}개` : "빠진 항목 없음"}
            </h3>
            {missing.length > 0 && (
              <ul className="contract-missing">
                {missing.map((name) => (
                  <li key={name}>
                    <a href={`#${fieldId(content, name)}`}>{name}</a>
                  </li>
                ))}
              </ul>
            )}
            <p className="hint">
              비어 있는 칸만 확인합니다. 내용이 법에 맞는지는 검토하지 않습니다.
            </p>
            {problem && <p id="people-note">{problem}</p>}
            <button
              type="submit"
              disabled={busy || Boolean(problem)}
              aria-describedby={problem ? "people-note" : undefined}
            >
              초안 저장
            </button>
            {notice}
          </section>
        </form>
        <section
          className="contract-preview"
          aria-label="계약서 미리보기"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 긴 본문을 키보드로 스크롤할 수 있어야 한다.
          tabIndex={0}
        >
          <ContractPaper
            title={template.name}
            content={content}
            values={shown}
            numbered={!saved?.legacy}
          />
          {!saved && <p className="hint">소속과 입사일은 저장할 때 인사 정보에서 채워집니다.</p>}
        </section>
      </div>
    </>
  );
}
