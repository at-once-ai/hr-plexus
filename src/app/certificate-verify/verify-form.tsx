"use client";

import { useState } from "react";
import { CERTIFICATE_KINDS, MAX_PDF_BYTES } from "@/modules/hris/certificates/client";

export function VerifyForm() {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      method="post"
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setBusy(true);
        setMessage("");
        try {
          const file = form.get("pdf");
          let digest: string | null = null;
          if (file instanceof File && file.size) {
            if (file.size > MAX_PDF_BYTES)
              throw new Error("원본 PDF는 5MiB 이하만 선택할 수 있습니다.");
            const bytes = await file.arrayBuffer();
            const hash = await crypto.subtle.digest("SHA-256", bytes);
            digest = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join(
              "",
            );
          }
          const response = await fetch("/api/certificates/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: form.get("token"), digest }),
            cache: "no-store",
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error);
          const result = data.result;
          setMessage(
            result
              ? `${result.issuer} · ${CERTIFICATE_KINDS[result.kind as keyof typeof CERTIFICATE_KINDS]} · ${result.issuedOn} · ${result.status === "issued" ? "유효" : "취소"} · ${result.matches === null ? "번호 상태만 확인했습니다." : result.matches ? "발급 원본과 파일이 일치합니다." : "선택한 파일이 발급 원본과 일치하지 않습니다."}`
              : "확인할 수 없는 번호입니다.",
          );
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "확인하지 못했습니다.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        진위 확인 번호
        <input
          name="token"
          required
          maxLength={32}
          minLength={32}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <label>
        원본 PDF(선택, 5MiB 이하)
        <input name="pdf" type="file" accept="application/pdf" />
      </label>
      <button type="submit" disabled={busy}>
        {busy ? "확인 중…" : "진위 확인"}
      </button>
      {message && (
        <p className="alert" role="status">
          {message}
        </p>
      )}
    </form>
  );
}
