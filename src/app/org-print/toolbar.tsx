"use client";

import { useState } from "react";

// 조직도 저장 단추(1-2b): PDF는 브라우저 인쇄(PDF로 저장), PNG는 그림을 2배 크기로 바꿔 내려받는다.
export function PrintToolbar({ fileName }: { fileName: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const savePng = async () => {
    setError("");
    const svg = document.getElementById("org-diagram");
    if (!(svg instanceof SVGSVGElement)) return;
    setBusy(true);
    try {
      const width = svg.width.baseVal.value;
      const height = svg.height.baseVal.value;
      const text = new XMLSerializer().serializeToString(svg);
      const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml;charset=utf-8" }));
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("그림을 읽지 못했습니다."));
        image.src = url;
      });
      const scale = 2;
      const canvas = document.createElement("canvas");
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("그림을 만들지 못했습니다.");
      ctx.scale(scale, scale);
      ctx.drawImage(image, 0, 0);
      URL.revokeObjectURL(url);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("그림을 만들지 못했습니다.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${fileName}.png`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch {
      setError("PNG로 저장하지 못했습니다. PDF로 저장을 써 주세요.");
    } finally {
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
