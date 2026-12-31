import type { ReactNode } from "react";
import { AtsTop } from "./top";

export const dynamic = "force-dynamic";

export default function AtsLayout({ children }: { children: ReactNode }) {
  return (
    <main className="page wide">
      <AtsTop />
      {children}
    </main>
  );
}
