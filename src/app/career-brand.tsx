"use client";

import { type ReactNode, useLayoutEffect, useRef } from "react";
import { onBrand } from "@/modules/ats/client";

// 회사 색을 CSS 변수로 넣는다. 운영 보안 머리글이 style 속성을 막으므로 스크립트로 정한다.
export function BrandScope({
  color,
  className,
  children,
}: {
  color: string;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--brand", color);
    ref.current?.style.setProperty("--on-brand", onBrand(color));
  }, [color]);
  return (
    <div ref={ref} className={`${className}${onBrand(color) === "#000000" ? " ink-dark" : ""}`}>
      {children}
    </div>
  );
}
