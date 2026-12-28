"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  areaOf,
  BASE,
  bodyChanges,
  CONFIRM,
  CONSENT_HR_NOTICE,
  type Content,
  counterpart,
  defaults,
  type EmployeeOption,
  type External,
  externalSystem,
  type Filled,
  fillable,
  hasMoney,
  isConsentKind,
  isExternalKind,
  isPerformanceDbKind,
  isSoloKind,
  type Kind,
  missingFields,
  type Original,
  PERFORMANCE_DB_NOTICE,
  packBase,
  parseContent,
  parseExternal,
  personLabel,
  type SignerOption,
} from "@/modules/econtract/client";
import { useLeaveWarning, useTask } from "../client-task";
import { contractApi } from "./api";
import { BodyEditor, toBody, toContent } from "./body-editor";
import { BLANK_EXTERNAL, type ExternalDraft, ExternalForm } from "./external-form";
import { fieldId } from "./field-id";
import { FieldInput } from "./field-input";
import { ContractPaper } from "./paper";
import { PersonPicker } from "./person-picker";
import { SignerPicker } from "./signer-picker";

type TemplateInfo = {
  id: string | null;
  kind: Kind;
  revision: number;
  name: string;
  content: Content;
};
export function ContractEditor({
  template,
  original,
  canSaveTemplate,
  system,
  saved,
}: {
  template: TemplateInfo;
  // 고친 곳을 비교할 원래 서식
  original: Original;
  canSaveTemplate: boolean;
  // 서버가 채우는 칸의 값. 새 계약에서는 사람을 고르면 이름과 사번을 미리 보여 준다.
  system: Record<string, string>;
  saved?: {
    id: string;
    revision: number;
    filled: Filled;
    employee: string;
    signer: string;
    external?: External;
    legacy?: true;
  };
}) {
  const router = useRouter();
  const area = areaOf(template.kind);
  const base = BASE[area];
  const solo = isSoloKind(template.kind);
  const consent = isConsentKind(template.kind);
  const perfDb = isPerformanceDbKind(template.kind);
  const { busy: running, run, notice } = useTask();
  // 저장한 뒤 화면이 넘어갈 때까지 단추를 다시 켜지 않아 초안이 두 번 생기지 않는다.
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [body, setBody] = useState(() => toBody(template.content));
  const [mode, setMode] = useState<"fill" | "body">("fill");
  const [pending, setPending] = useState(false);
  const content = toContent(body);
  const edited = JSON.stringify(content) !== JSON.stringify(toContent(toBody(template.content)));
  const [typed, setFilled] = useState<Filled>(
    saved?.filled ?? defaults(template.content, template.kind),
  );
  // 지운 칸의 값은 버리고 새 칸은 비워 둔다.
  const filled: Filled = {
    confirmed: typed.confirmed,
    values: Object.fromEntries(
      fillable(content, template.kind).map((f) => [f.name, typed.values[f.name] ?? f.value]),
    ),
  };
  const [templateName, setTemplateName] = useState(`${template.name} 수정본`.slice(0, 60));
  const [templateNews, setTemplateNews] = useState("");
  const [employee, setEmployee] = useState<EmployeeOption | null>(null);
  const [signer, setSigner] = useState<SignerOption | null>(null);
  const [signerName, setSignerName] = useState("");
  // 외부인과의 계약이면 직원 대신 상대방 정보를 적는다. 임원임용은 둘 중에 고른다.
  const [external, setExternal] = useState<ExternalDraft | null>(
    saved
      ? saved.external
        ? { ...BLANK_EXTERNAL, ...saved.external }
        : null
      : isExternalKind(template.kind)
        ? BLANK_EXTERNAL
        : null,
  );
  let outside: External | null = null;
  let externalProblem = "";
  if (external)
    try {
      outside = parseExternal(external);
    } catch (error) {
      externalProblem = error instanceof Error ? error.message : "상대방 정보를 확인하세요.";
    }
  const [dirty, setDirty] = useState(false);
  useLeaveWarning(dirty);
  // 빠진 항목 링크로 들어오면 그 칸에서 시작한다.
  useEffect(() => {
    document.getElementById(window.location.hash.slice(1))?.focus();
  }, []);

  const fields = fillable(content, template.kind);
  const missing = missingFields(content, filled, template.kind);
  let bodyProblem = "";
  if (edited)
    try {
      parseContent(template.kind, content);
    } catch (error) {
      bodyProblem = error instanceof Error ? error.message : "본문을 확인하세요.";
    }
  const changes = bodyChanges(content, packBase(original, content));
  const same = Boolean(!solo && !external && signer && employee?.userId === signer.userId);
  const problem = pending
    ? "적던 칸을 적용하거나 지우세요. 그대로 두면 사라집니다."
    : bodyProblem
      ? `본문을 확인하세요: ${bodyProblem}`
      : externalProblem
        ? `상대방 정보를 확인하세요. ${externalProblem}`
        : saved
          ? ""
          : same
            ? "직원과 회사 서명자는 서로 다른 사람이어야 합니다."
            : solo
              ? !employee?.userId
                ? "서명할 직원을 먼저 고르세요."
                : ""
              : (!external && !employee?.userId) || !signer
                ? external
                  ? "회사 서명자를 먼저 고르세요."
                  : "계약할 직원과 회사 서명자를 먼저 고르세요."
                : !signer.name && !signerName.trim()
                  ? "회사 서명자의 이름을 적으세요."
                  : "";
  const shown = {
    ...system,
    ...(!external && employee && { "직원 이름": employee.name, 사번: employee.empNo }),
    ...(outside &&
      externalSystem(template.kind, outside, system.회사명, system["회사 서명자"] ?? "")),
    ...(!solo && signer && { "회사 서명자": signer.name ?? signerName }),
    ...filled.values,
  };
  const save = () =>
    run(async () => {
      const { id } = await contractApi<{ id: string }>(
        saved ? "revise" : "create",
        saved
          ? {
              id: saved.id,
              expectedRevision: saved.revision,
              content: filled,
              body: edited ? content : null,
              external: outside,
            }
          : {
              employeeId: external ? null : employee?.id,
              employeeUserId: external ? null : employee?.userId,
              external: outside,
              companySignerId: solo ? null : signer?.userId,
              companySignerName: solo || signer?.name ? null : signerName,
              template: { id: template.id, kind: template.kind, revision: template.revision },
              content: filled,
              body: edited ? content : null,
            },
      );
      setDirty(false);
      setDone(true);
      router.push(`${base}/${id}`);
    });
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>{saved ? "계약 고치기" : "새 계약 쓰기"}</h2>
          <p className="muted">
            {template.name} · 칸을 채우면 계약서에 바로 들어갑니다. 필요하면 이 계약의 본문도 고칠
            수 있습니다. 다 채우지 않아도 초안으로 저장됩니다.
          </p>
        </div>
        <a href={saved ? `${base}/${saved.id}` : `${base}/new`}>
          {saved ? "계약 보기" : "다른 서식 고르기"}
        </a>
      </div>
      {isExternalKind(template.kind) && (
        <p className="alert">
          앱은 이 계약이 법에 맞는지 판단하지 않습니다.{" "}
          {area === "hr" &&
            "계약서를 이렇게 써도 실제로 근로자처럼 일하면 근로자로 볼 수 있습니다. "}
          {template.kind !== "business-nda" &&
            "용역 위탁이 하도급법 대상이면 작업을 시작하기 전에 서면을 줘야 합니다. "}
          전문가에게 확인하세요.
        </p>
      )}
      {consent && <p className="alert">{CONSENT_HR_NOTICE}</p>}
      {perfDb && <p className="alert warning">{PERFORMANCE_DB_NOTICE}</p>}
      {!saved && template.kind === "executive" && (
        <fieldset className="panel">
          <legend>계약 상대</legend>
          {[false, true].map((outsider) => (
            <label key={String(outsider)} className="contract-person">
              <input
                type="radio"
                name="side"
                checked={Boolean(external) === outsider}
                onChange={() => {
                  setDirty(true);
                  setExternal(outsider ? BLANK_EXTERNAL : null);
                }}
              />
              {outsider ? "회사 계정이 없는 외부인" : "회사 계정이 있는 직원"}
            </label>
          ))}
        </fieldset>
      )}
      {external && (
        <ExternalForm
          personOnly={!isExternalKind(template.kind)}
          value={external}
          onChange={(next) => {
            setDirty(true);
            setExternal(next);
          }}
        />
      )}
      {saved ? (
        <section className="panel">
          <h3>서명자</h3>
          <p>
            {solo
              ? `직원 단독 서명 · ${saved.employee} (회사 서명자 없음)`
              : `회사 서명자 ${saved.signer} → ${counterpart(Boolean(external))} ${saved.employee}`}
          </p>
          <p className="hint">
            {external
              ? "회사 서명자를 바꾸려면 새로 작성하세요. 상대방 정보는 아래에서 고칠 수 있습니다."
              : "서명자를 바꾸려면 이 초안을 취소하고 새로 작성하세요."}
          </p>
        </section>
      ) : (
        <div className="contract-people">
          {!external && (
            <PersonPicker<EmployeeOption & { label: string; disabled?: string }>
              title={solo ? "서명할 직원" : "계약할 직원"}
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
          )}
          {!solo && (
            <SignerPicker
              signer={signer}
              name={signerName}
              onSelect={(row) => {
                setDirty(true);
                setSigner(row);
              }}
              onName={setSignerName}
            />
          )}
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
          {!saved?.legacy && (
            <div className="actions">
              <button
                type="button"
                className={mode === "fill" ? undefined : "secondary"}
                aria-pressed={mode === "fill"}
                disabled={pending}
                onClick={() => setMode("fill")}
              >
                칸 채우기
              </button>
              <button
                type="button"
                className={mode === "body" ? undefined : "secondary"}
                aria-pressed={mode === "body"}
                onClick={() => setMode("body")}
              >
                본문 고치기
              </button>
            </div>
          )}
          {mode === "body" && (
            // biome-ignore lint/a11y/noStaticElementInteractions: 입력 칸의 Enter로 계약이 저장되는 것만 막는다.
            <div
              className="contract-form"
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.target instanceof HTMLInputElement)
                  event.preventDefault();
              }}
            >
              <p className="alert">
                이 문서의 본문만 바뀌고 원래 서식은 그대로입니다.
                {!solo && " 고친 조항은 회사 서명자에게 표시됩니다."} 앱은 고친 문구가 법에 맞는지
                검토하지 않습니다.
              </p>
              <BodyEditor
                kind={template.kind}
                body={body}
                defaults={false}
                onChange={(next) => {
                  setDirty(true);
                  setTemplateNews("");
                  setBody(next);
                  // 본문이 바뀌면 앞서 한 금액 확인은 무효다.
                  setFilled((now) => ({ ...now, confirmed: false }));
                }}
                onPending={setPending}
                onFieldEdit={({ from, field, sameType }) =>
                  setFilled(({ values, confirmed }) => {
                    const { [from]: value = "", ...rest } = values;
                    if (!field) return { confirmed, values: rest };
                    // 종류가 바뀌었거나 없어진 선택 항목이면 다시 채우게 한다.
                    const usable = sameType && (!field.options || field.options.includes(value));
                    return { confirmed, values: { ...rest, [field.name]: usable ? value : "" } };
                  })
                }
              />
              {canSaveTemplate && (
                <section className="panel" aria-labelledby="as-template">
                  <h3 id="as-template">다음에도 쓰기</h3>
                  <p className="muted">
                    지금 본문을 새 회사 서식으로 저장합니다. 채운 값은 저장하지 않으며, 쓰던 계약은
                    그대로 이어 씁니다.
                  </p>
                  <div className="field">
                    <label htmlFor="as-template-name">서식 이름</label>
                    <input
                      id="as-template-name"
                      value={templateName}
                      maxLength={60}
                      autoComplete="off"
                      onChange={(event) => {
                        setTemplateNews("");
                        setTemplateName(event.target.value);
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    disabled={
                      busy ||
                      !(edited || changes) ||
                      pending ||
                      Boolean(bodyProblem) ||
                      !templateName.trim() ||
                      Boolean(templateNews)
                    }
                    onClick={() =>
                      void run(async () => {
                        await contractApi("save-template", {
                          id: null,
                          kind: template.kind,
                          expectedRevision: 1,
                          name: templateName,
                          content,
                        });
                        setTemplateNews("회사 서식으로 저장했습니다. 계약은 아직 저장 전입니다.");
                      })
                    }
                  >
                    우리 회사 서식으로 저장
                  </button>
                  <p role="status">{templateNews}</p>
                </section>
              )}
            </div>
          )}
          {mode === "fill" && (
            <fieldset className="panel">
              <legend>바뀌는 내용</legend>
              {fields.map((field) => (
                <FieldInput
                  key={field.name}
                  id={fieldId(content, field.name, template.kind)}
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
                    id={fieldId(content, CONFIRM, template.kind)}
                    checked={filled.confirmed}
                    onChange={(event) => {
                      const { checked } = event.target;
                      setDirty(true);
                      setFilled((now) => ({ ...now, confirmed: checked }));
                    }}
                  />
                  금액을 직접 확인했습니다.
                  {area === "hr" && " 급여 시스템에서 가져온 값이 아닙니다."}
                </label>
              )}
            </fieldset>
          )}
          <section className="panel" aria-labelledby="check-title">
            <h3 id="check-title">
              {missing.length ? `빠진 항목 ${missing.length}개` : "빠진 항목 없음"}
            </h3>
            {missing.length > 0 && (
              <ul className="contract-missing">
                {missing.map((name) => (
                  <li key={name}>
                    <a
                      href={`#${fieldId(content, name, template.kind)}`}
                      onClick={(event) => {
                        // 본문을 고치던 중이면 칸 채우기로 바꾼 뒤 그 칸으로 간다.
                        event.preventDefault();
                        if (pending) return;
                        setMode("fill");
                        requestAnimationFrame(() =>
                          document.getElementById(fieldId(content, name, template.kind))?.focus(),
                        );
                      }}
                    >
                      {name}
                    </a>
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
            changes={changes}
            title={template.name}
            content={content}
            kind={template.kind}
            values={shown}
            numbered={!saved?.legacy}
          />
          {!saved && !external && (
            <p className="hint">소속과 입사일은 저장할 때 인사 정보에서 채워집니다.</p>
          )}
        </section>
      </div>
    </>
  );
}
