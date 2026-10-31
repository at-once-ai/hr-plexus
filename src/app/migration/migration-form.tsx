"use client";

import { useState } from "react";
import type { Issue, MigrationResult } from "@/modules/migration";

// 템플릿 내려받기 → 기준일·파일 고르기 → 검증 → (오류면 오류 목록·오류 표시 파일) → 요약 확인 → 반영
// 반영할 때는 같은 파일을 다시 보내고, 서버가 다시 검증한 뒤 반영한다(파일은 서버에 저장하지 않음).

type Step =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "checked"; result: MigrationResult; errorFile: string | null }
  | { kind: "done"; result: MigrationResult }
  | { kind: "failed"; message: string };

const MAX_SHOWN = 200;

async function send(path: string, file: File, baseDate: string) {
  const form = new FormData();
  form.set("file", file);
  form.set("baseDate", baseDate);
  const response = await fetch(path, { method: "POST", body: form });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "처리하지 못했습니다.");
  return body as { result: MigrationResult; errorFile?: string | null };
}

export function download(base64: string, name: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(
    new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function IssueTable({ issues, caption }: { issues: Issue[]; caption: string }) {
  return (
    <div className="table-wrap">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">시트</th>
            <th scope="col">행</th>
            <th scope="col">열</th>
            <th scope="col">내용</th>
          </tr>
        </thead>
        <tbody>
          {issues.slice(0, MAX_SHOWN).map((i) => (
            <tr key={`${i.sheet}|${i.row}|${i.column}|${i.message}`}>
              <td>{i.sheet || "파일"}</td>
              <td>{i.row ?? ""}</td>
              <td>{i.column ?? ""}</td>
              <td>{i.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {issues.length > MAX_SHOWN && (
        <p className="hint">
          처음 {MAX_SHOWN}건만 보여줍니다. 전체는 오류 표시 파일의 "오류 목록" 시트에 있습니다.
        </p>
      )}
    </div>
  );
}

function SummaryList({ result }: { result: MigrationResult }) {
  const s = result.summary;
  if (!s) return null;
  return (
    <ul className="summary">
      <li>코드 {s.codes}개</li>
      <li>조직 {s.orgs}개</li>
      <li>
        사원 {s.employees}명(그중 휴직 {s.onLeave}명)
      </li>
      <li>겸직 {s.concurrents}건</li>
    </ul>
  );
}

export function MigrationForm({ today }: { today: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [baseDate, setBaseDate] = useState(today);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const busy = step.kind === "busy";

  const run = async (label: string, fn: () => Promise<Step>) => {
    setStep({ kind: "busy", label });
    try {
      setStep(await fn());
    } catch (error) {
      setStep({ kind: "failed", message: (error as Error).message });
    }
  };

  const check = () =>
    file &&
    run("검증하는 중…", async () => {
      const { result, errorFile } = await send("/api/migration/validate", file, baseDate);
      return { kind: "checked", result, errorFile: errorFile ?? null };
    });

  const apply = () =>
    file &&
    run("반영하는 중…", async () => {
      const { result } = await send("/api/migration/apply", file, baseDate);
      return result.ok ? { kind: "done", result } : { kind: "checked", result, errorFile: null };
    });

  if (step.kind === "done") {
    return (
      <section>
        <p className="notice" role="status">
          반영했습니다. 이관 기준일 {baseDate}부터 조직도와 사원 정보를 조회할 수 있습니다.
        </p>
        <SummaryList result={step.result} />
        <p>
          <a href="/migration/result">이관 결과 확인</a>에서 날짜별 조직도와 인원을 볼 수 있습니다.
        </p>
        <p className="muted">
          다음 할 일: HR 담당자 계정을 사원과 연결하고 역할을 줍니다. 계정 관리 화면은 1단계에서
          제공하며, 그 전에는 운영사에 요청하세요. 그다음 HR 담당자가 과거 이력 이관을 할 수
          있습니다(선택).
        </p>
      </section>
    );
  }

  return (
    <section>
      <ol className="steps">
        <li>
          <a href="/api/migration/template">템플릿 내려받기</a>. 안내 시트를 읽고
          코드표·조직·사원·겸직 시트를 채웁니다.
        </li>
        <li>
          이관 기준일과 채운 파일을 고르고 검증합니다. 오류가 있으면 아무것도 반영하지 않습니다.
        </li>
        <li>요약을 확인하고 반영합니다. 표준 이관은 한 번만 할 수 있습니다.</li>
      </ol>

      <div className="form">
        <label htmlFor="baseDate">이관 기준일</label>
        <input
          id="baseDate"
          type="date"
          value={baseDate}
          max={today}
          aria-describedby="baseDate-hint"
          onChange={(e) => {
            setBaseDate(e.target.value);
            setStep({ kind: "idle" });
          }}
        />
        <p id="baseDate-hint" className="hint">
          이 날짜부터 현재 상태가 효력을 가집니다. 오늘이나 지난 날짜만 고를 수 있습니다.
        </p>
        <label htmlFor="file">이관 파일(.xlsx, 10MB까지)</label>
        <input
          id="file"
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setStep({ kind: "idle" });
          }}
        />
        <button type="button" onClick={check} disabled={!file || !baseDate || busy}>
          {busy && step.label.startsWith("검증") ? step.label : "검증하기"}
        </button>
      </div>

      {step.kind === "failed" && (
        <p className="error" role="alert">
          {step.message}
        </p>
      )}

      {step.kind === "checked" && !step.result.ok && (
        <section aria-live="polite">
          <h2>오류 {step.result.errors.length}건</h2>
          <p>고친 파일 전체를 다시 올리세요. 오류 표시 파일을 고쳐 그대로 올려도 됩니다.</p>
          {step.errorFile && (
            <button
              type="button"
              className="secondary"
              onClick={() => download(step.errorFile as string, "데이터이관_오류표시.xlsx")}
            >
              오류 표시 파일 내려받기
            </button>
          )}
          <IssueTable issues={step.result.errors} caption="오류 목록" />
        </section>
      )}

      {step.kind === "checked" && step.result.warnings.length > 0 && (
        <IssueTable issues={step.result.warnings} caption="경고(반영에는 영향 없음)" />
      )}

      {step.kind === "checked" && step.result.ok && (
        <section aria-live="polite">
          <h2>검증 통과</h2>
          <p>이관 기준일 {baseDate}로 아래 내용을 반영합니다.</p>
          <SummaryList result={step.result} />
          <button type="button" onClick={apply} disabled={busy}>
            반영하기
          </button>
        </section>
      )}

      {busy && step.label.startsWith("반영") && (
        <p className="muted" role="status">
          {step.label}
        </p>
      )}
    </section>
  );
}
