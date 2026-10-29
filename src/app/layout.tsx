import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: "HR 플랫폼" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
