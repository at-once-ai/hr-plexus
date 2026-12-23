"use client";

import { useState } from "react";
import { pngExportSize } from "@/lib/org-diagram";

// 조직도 저장 단추(1-2b): PDF는 브라우저 인쇄(PDF로 저장), PNG는 그림을 2배 크기로 바꿔 내려받는다.
export function PrintToolbar({ fileName }: { fileName: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const savePng = async () => {
    setError("");
    const svg = document.getElementById("org-diagram");
    if (!(svg instanceof SVGSVGElement)) return;
    const size = pngExportSize(svg.width.baseVal.value, svg.height.baseVal.value);
    if (!size) {
      setError("그림이 너무 큽니다. 시작 조직·표시 깊이를 줄이거나 PDF로 저장해 주세요.");
      return;
    }
    setBusy(true);
    let sourceUrl: string | undefined;
    let downloadUrl: string | undefined;
    try {
      const text = new XMLSerializer().serializeToString(svg);
      const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml;charset=utf-8" }));
      sourceUrl = url;
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("그림을 읽지 못했습니다."));
        image.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("그림을 만들지 못했습니다.");
      ctx.scale(size.scale, size.scale);
      ctx.drawImage(image, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("그림을 만들지 못했습니다.");
      const link = document.createElement("a");
      downloadUrl = URL.createObjectURL(blob);
      link.href = downloadUrl;
      link.download = `${fileName}.png`;
      link.click();
    } catch {
      setError("PNG로 저장하지 못했습니다. PDF로 저장을 써 주세요.");
    } finally {
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => window.print()}>
        PDF로 저장
      </button>
      <button type="button" className="secondary" onClick={savePng} disabled={busy}>
        {busy ? "만드는 중…" : "PNG 이미지 저장"}
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
