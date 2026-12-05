import type { ReactNode } from "react";
import { OperatorShell } from "./operator-shell";

export const dynamic = "force-dynamic";

export default function OperatorLayout({ children }: { children: ReactNode }) {
  return <OperatorShell>{children}</OperatorShell>;
}
