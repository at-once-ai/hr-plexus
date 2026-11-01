import { getDb } from "@/db/client";
import { AccessDeniedError, requirePermission, todayOf, withSession } from "@/modules/auth";
import { listCodes } from "@/modules/core-hr";
import { ActionForm } from "../../settings/forms";
import { loadShell } from "../../shell";
import { codeAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "코드표 · HR 플랫폼" };

const KINDS = [
  ["org_unit", "조직 단위"],
  ["grade", "직급"],
  ["position", "직위"],
  ["duty", "직책"],
  ["employment_type", "고용형태"],
  ["job", "직무"],
] as const;

// 코드표(1-2 E2): 전사 HR만 추가·폐지. 승인 절차 없음(PRD 14.4-7).
export default async function CodesPage() {
  const shell = await loadShell();
  const data = await withSession(getDb(), shell.session, async (tx) => {
    await requirePermission(tx, "hr.all", { action: "code.view" });
    return { codes: await listCodes(tx), today: await todayOf(tx) };
  }).catch((error: unknown) => {
    if (error instanceof AccessDeniedError) return null;
    throw error;
  });
  if (!data) {
    return (
      <main className="page">
        <h1>코드표</h1>
        <p>전사 범위 HR 담당자만 볼 수 있는 화면입니다.</p>
      </main>
    );
  }
  return (
    <main className="page wide">
      <div className="page-head">
        <div>
          <h1>코드표</h1>
          <p className="muted">
            발령·조직 입력에서 고르는 값입니다. 폐지한 코드는 과거 이력에 그대로 남고, 폐지 다음
            날부터 새로 고를 수 없습니다.
          </p>
        </div>
      </div>
      <section className="panel" aria-labelledby="new-code">
        <h2 id="new-code">코드 추가</h2>
        <ActionForm action={codeAction} submit="추가" className="form grid-form">
          <input type="hidden" name="op" value="create" />
          <label className="field">
            종류
            <select name="kind" required defaultValue="grade">
              {KINDS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            이름
            <input name="name" required maxLength={100} />
          </label>
          <label className="field">
            코드(비우면 자동)
            <input name="code" maxLength={50} />
          </label>
          <label className="choice">
            <input type="checkbox" name="isLeader" /> 조직장 직책(직책일 때만)
          </label>
        </ActionForm>
      </section>
      {KINDS.map(([kind, label]) => {
        const rows = data.codes
          .filter((c) => c.kind === kind)
          .sort((a, b) => a.code.localeCompare(b.code));
        return (
          <section key={kind} aria-labelledby={`k-${kind}`}>
            <h2 id={`k-${kind}`}>
              {label} <span className="muted">{rows.length}개</span>
            </h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">코드</th>
                    <th scope="col">이름</th>
                    <th scope="col">사용 기간</th>
                    <th scope="col">폐지</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={4} className="empty">
                        없음
                      </td>
                    </tr>
                  )}
                  {rows.map((c) => {
                    const closed = !!c.validTo && c.validTo < data.today;
                    return (
                      <tr key={c.id}>
                        <td className="nowrap">{c.code}</td>
                        <td>
                          {c.name}
                          {c.isLeader && <span className="badge info">조직장</span>}
                          {closed && <span className="badge">폐지</span>}
                        </td>
                        <td className="nowrap">
                          {c.validFrom === "1900-01-01" ? "처음부터" : c.validFrom} ~{" "}
                          {c.validTo ?? ""}
                        </td>
                        <td>
                          {!c.validTo && (
                            <ActionForm
                              action={codeAction}
                              submit="폐지"
                              className="inline-form"
                              variant="secondary"
                            >
                              <input type="hidden" name="op" value="close" />
                              <input type="hidden" name="codeId" value={c.id} />
                              <input
                                type="date"
                                name="lastDay"
                                required
                                aria-label="마지막 사용일"
                                defaultValue={data.today}
                              />
                            </ActionForm>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </main>
  );
}
