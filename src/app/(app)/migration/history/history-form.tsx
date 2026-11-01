"use client";

import { useState } from "react";
import type { HistoryResult } from "@/modules/migration";
import { download, IssueTable } from "../migration-form";

// 상태 → 템플릿 내려받기 → 파일 고르기 → 검증 → (오류면 오류 목록·오류 표시 파일) → 요약과 책임 동의 → 반영.
// 반영된 건이 있으면 되돌리기(사유). 반영할 때는 같은 파일을 다시 보내고 서버가 다시 검증한다.

type Step =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "checked"; result: HistoryResult; errorFile: string | null }
  | { kind: "done"; result: HistoryResult }
  | { kind: "reverted" }
  | { kind: "failed"; message: string };

type History = { changeId: string; from: string; corrections: number } | null;

async function send(path: string, file: File, consent = false) {
  const form = new FormData();
  form.set("file", file);
  if (consent) form.set("consent", "yes");
  const response = await fetch(path, { method: "POST", body: form });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "처리하지 못했습니다.");
  return body as { result: HistoryResult; errorFile?: string | null };
}

function SummaryList({ result }: { result: HistoryResult }) {
  const s = result.summary;
  if (!s) return null;
  return (
    <ul className="summary">
      <li>과거 코드 {s.newCodes}개</li>
      <li>
        조직 이력 {s.orgRows}행(과거에만 있던 조직 {s.pastOrgs}개)
      </li>
      <li>퇴사자 {s.retirees}명</li>
      <li>
        발령 이력 {s.appointments}행(이력이 있는 재직자 {s.employeesWithHistory}명, 없는 재직자{" "}
        {s.employeesWithoutHistory}명)
      </li>
      <li>겸직 이력 {s.concurrents}건</li>
    </ul>
  );
}

function Revert({ history, onDone }: { history: NonNullable<History>; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revert = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/migration/history/revert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "처리하지 못했습니다.");
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <p className="notice" role="status">
        과거 이력이 반영돼 있습니다({history.from}부터 조회할 수 있음). 작은 실수는 정정으로 고치고,
        다시 올리려면 먼저 되돌리세요.
      </p>
      <h2>되돌리기</h2>
      <p>
        이 파일로 넣은 조직 이력·발령 이력·퇴사자·과거 코드를 모두 지웁니다.
        {history.corrections > 0 && (
          <strong>
            {" "}
            이 데이터에 한 정정 {history.corrections}건도 함께 사라집니다. 다시 올릴 파일에 반영해
            두세요.
          </strong>
        )}
      </p>
      <div className="form">
        <label htmlFor="reason">되돌리는 사유(필수)</label>
        <input
          id="reason"
          value={reason}
          maxLength={2000}
          onChange={(e) => setReason(e.target.value)}
        />
        <button type="button" onClick={revert} disabled={busy || !reason.trim()}>
          {busy ? "되돌리는 중…" : "되돌리기"}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function HistoryForm({
  baseDate,
  history,
  consentText,
}: {
  baseDate: string;
  history: History;
  consentText: string;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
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
      const { result, errorFile } = await send("/api/migration/history/validate", file);
      return { kind: "checked", result, errorFile: errorFile ?? null };
    });

  const apply = () =>
    file &&
    run("반영하는 중…", async () => {
      const { result } = await send("/api/migration/history/apply", file, consent);
      return result.ok ? { kind: "done", result } : { kind: "checked", result, errorFile: null };
    });

  if (step.kind === "done") {
    return (
      <section>
        <p className="notice" role="status">
          반영했습니다. 기준일({baseDate}) 전 날짜의 조직·발령 이력과 퇴사자가 들어갔습니다.{" "}
          <a href="/migration/result">이관 결과 확인</a>에서 날짜별 조직도와 인원을 볼 수 있습니다.
        </p>
        <SummaryList result={step.result} />
      </section>
    );
  }
  if (step.kind === "reverted") {
    return (
      <p className="notice" role="status">
        되돌렸습니다. 고친 파일 전체를 다시 올리려면 화면을 새로 고치세요.
      </p>
    );
  }
  if (history) return <Revert history={history} onDone={() => setStep({ kind: "reverted" })} />;

  return (
    <section>
      <p>
        표준 이관 기준일({baseDate}) 전날까지의 조직·발령 이력과 퇴사자를 올립니다. 기준일 상태는
        바뀌지 않습니다.
      </p>
      <ol className="steps">
        <li>
          <a href="/api/migration/history/template">템플릿 내려받기</a>. 지금 코드표와 기준일 조직이
          채워진 이 회사 전용 템플릿입니다. 안내 시트와 <a href="/migration/guide">이관 가이드</a>를
          읽고 채웁니다.
        </li>
        <li>채운 파일을 고르고 검증합니다. 오류가 있으면 아무것도 반영하지 않습니다.</li>
        <li>요약을 확인하고 책임 안내에 동의한 뒤 반영합니다.</li>
      </ol>

      <div className="form">
        <label htmlFor="file">과거 이력 파일(.xlsx, 10MB까지)</label>
        <input
          id="file"
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setConsent(false);
            setStep({ kind: "idle" });
          }}
        />
        <button type="button" onClick={check} disabled={!file || busy}>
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
              onClick={() => download(step.errorFile as string, "과거이력이관_오류표시.xlsx")}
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
          <SummaryList result={step.result} />
          <div className="consent">
            <input
              id="consent"
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <label htmlFor="consent">{consentText} 이 안내에 동의합니다.</label>
          </div>
          <button type="button" onClick={apply} disabled={busy || !consent}>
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
