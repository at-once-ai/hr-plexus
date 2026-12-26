"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { REASON_MAX } from "@/modules/econtract/client";
import { ApiFailure, useTask } from "../client-task";
import { contractApi } from "./api";

const LOST = "내려받지 못했습니다. 잠시 뒤 다시 시도하세요.";
async function download(id: string, reason: string | null, fallback: string) {
  let response: Response;
  try {
    response = await fetch("/api/econtract/document/download", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, reason }),
    });
  } catch {
    throw new Error(LOST);
  }
  if (!response.ok) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiFailure(error ?? LOST, response.status);
  }
  const name = /filename="([A-Z0-9-]+\.pdf)"/.exec(
    response.headers.get("content-disposition") ?? "",
  )?.[1];
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name ?? fallback;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 완료 계약서 내려받기. 받을 때마다 받은 사람과 시각이 PDF에 들어간다.
export function DocumentPanel({
  id,
  number,
  reasonRequired = false,
}: {
  id: string;
  number: string | null;
  reasonRequired?: boolean;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [reason, setReason] = useState("");
  const [news, setNews] = useState("");
  return (
    <section className="panel" aria-labelledby="document-title">
      <h3 id="document-title">완료 계약서</h3>
      {number && <p>문서번호 {number}</p>}
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          setNews("");
          void run(async () => {
            await download(id, reasonRequired ? reason : null, "econtract.pdf");
            setNews("내려받았습니다. 받은 기록이 남았습니다.");
            router.refresh();
          });
        }}
      >
        {reasonRequired && (
          <div className="field">
            <label htmlFor="download-reason">직원 대신 받는 사유 (필수, {REASON_MAX}자까지)</label>
            <textarea
              id="download-reason"
              value={reason}
              maxLength={REASON_MAX}
              rows={2}
              required
              onChange={(event) => setReason(event.target.value)}
            />
            <p className="hint">
              직원이 퇴사했거나 계정을 쓸 수 없어 문서함을 볼 수 없습니다. 본인에게 전달할 때만
              내려받으세요.
            </p>
          </div>
        )}
        <button type="submit" disabled={busy || (reasonRequired && !reason.trim())}>
          PDF 내려받기
        </button>
        <p role="status">{news}</p>
      </form>
      {notice}
      <p className="hint">
        PDF의 모든 쪽에 내 이메일과 받은 시각이 들어갑니다. 임금 등 개인정보가 있으니 안전하게
        보관하세요. 시험용이며 법적 효력이 없습니다.
      </p>
    </section>
  );
}

type Match = {
  id: string;
  number: string;
  role: "hr" | "company" | "employee";
  copiedAt: string | null;
  copiedBy: string | null;
} | null;

// 가진 PDF가 앱의 문서와 같은지 확인한다. 해시만 보내고 파일은 보내지 않는다.
export function VerifyPdf() {
  const { busy, run, notice } = useTask();
  const [match, setMatch] = useState<Match | undefined>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const file = new FormData(event.currentTarget).get("pdf");
    setMatch(undefined);
    void run(async () => {
      if (!(file instanceof File) || !file.size) throw new Error("PDF 파일을 고르세요.");
      if (file.size > 20 * 1024 * 1024) throw new Error("20MB 이하의 PDF만 확인할 수 있습니다.");
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
        "",
      );
      setMatch(await contractApi<Match>("verify", { hash }));
    });
  };
  return (
    <details className="workspace-help">
      <summary>가지고 있는 PDF가 앱의 문서와 같은지 확인</summary>
      <form className="form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="verify-pdf">계약서 PDF</label>
          <input id="verify-pdf" name="pdf" type="file" accept="application/pdf" required />
          <p className="hint">파일은 보내지 않습니다. 브라우저에서 계산한 값만 비교합니다.</p>
        </div>
        <button type="submit" disabled={busy}>
          확인하기
        </button>
      </form>
      {notice}
      <div role="status">
        {match && (
          <p className="alert success">
            <strong>앱의 문서와 같습니다.</strong> 문서번호 {match.number}
            {match.copiedAt &&
              ` · ${match.copiedAt}에${match.copiedBy ? ` ${match.copiedBy}이(가)` : ""} 내려받은 파일`}{" "}
            <a
              href={
                match.role === "hr" ? `/econtract/${match.id}` : `/econtract/received/${match.id}`
              }
            >
              계약 보기
            </a>
          </p>
        )}
        {match === null && (
          <p className="alert warning">
            <strong>일치하는 문서가 없습니다.</strong> 고친 파일일 수 있지만, 다시 저장하거나 스캔한
            파일과 내가 볼 수 없는 계약도 이렇게 나옵니다.
          </p>
        )}
      </div>
    </details>
  );
}
