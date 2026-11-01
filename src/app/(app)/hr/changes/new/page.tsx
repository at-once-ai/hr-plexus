import { getDb } from "@/db/client";
import { todayOf, withSession } from "@/modules/auth";
import { ActionForm } from "../../../settings/forms";
import { loadShell } from "../../../shell";
import { createChangeAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "새 변경 건 · HR 플랫폼" };

const KINDS = [
  { value: "hire", label: "입사", hint: "새 사원 등록" },
  { value: "personnel", label: "발령", hint: "승진·전보·직책·겸직·휴직·복직·퇴사" },
  { value: "org", label: "조직 변경", hint: "신설·이름/상위 변경·폐지(전사 HR)" },
  { value: "batch", label: "일괄", hint: "조직 변경과 발령을 한 건으로(정기 인사)" },
] as const;

// 새 변경 건(1-2 E6): 종류·효력일·제목을 정하면 상세 화면에서 줄을 넣는다.
export default async function NewChangePage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string }>;
}) {
  const shell = await loadShell();
  const q = await searchParams;
  const today = await withSession(getDb(), shell.session, todayOf);
  const kinds = KINDS.filter((k) => shell.hrAll || (k.value !== "org" && k.value !== "batch"));
  const initial = kinds.find((k) => k.value === q.kind)?.value ?? kinds[0].value;
  if (!shell.hr) {
    return (
      <main className="page">
        <h1>새 변경 건</h1>
        <p>HR 담당자만 만들 수 있습니다.</p>
      </main>
    );
  }
  return (
    <main className="page">
      <p>
        <a href="/hr/changes">← 변경 건</a>
      </p>
      <h1>새 변경 건</h1>
      <section className="panel">
        <ActionForm action={createChangeAction} submit="만들고 줄 넣기" pending="만드는 중…">
          <fieldset>
            <legend>종류</legend>
            {kinds.map((k) => (
              <label key={k.value} className="choice">
                <input
                  type="radio"
                  name="kind"
                  value={k.value}
                  defaultChecked={k.value === initial}
                />{" "}
                {k.label} <span className="muted">· {k.hint}</span>
              </label>
            ))}
          </fieldset>
          <label htmlFor="effectiveDate">효력일</label>
          <input
            id="effectiveDate"
            name="effectiveDate"
            type="date"
            defaultValue={today}
            required
          />
          <p className="hint">입사일·발령일·조직 변경일. 미래 날짜면 그날 자동으로 반영됩니다.</p>
          <label htmlFor="title">제목(선택)</label>
          <input id="title" name="title" maxLength={100} placeholder="예: 2026년 12월 정기 인사" />
        </ActionForm>
      </section>
    </main>
  );
}
