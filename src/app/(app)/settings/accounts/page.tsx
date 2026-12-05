import { listEmployeesForAccounts, listUsers } from "@/modules/auth";
import { ROLE_NAMES } from "../../shell";
import { createAccountAction } from "../actions";
import { adminView, NOT_ADMIN } from "../admin";
import { ActionForm } from "../forms";
import { accountStatus } from "./status";

export const dynamic = "force-dynamic";
export const metadata = { title: "계정·역할 · HR 플랫폼" };

// 계정 목록·만들기(1-1 D4)
export default async function AccountsPage() {
  const data = await adminView(async (tx) => {
    const users = await listUsers(tx);
    const employees = await listEmployeesForAccounts(tx);
    return { users, employees };
  });
  if (!data) {
    return (
      <main className="page">
        <h1>계정·역할</h1>
        <p>{NOT_ADMIN}</p>
      </main>
    );
  }
  const byEmployee = new Map(data.employees.map((e) => [e.employeeId, e]));
  const linked = new Set(data.users.map((u) => u.employeeId).filter(Boolean));
  const free = data.employees.filter((e) => !linked.has(e.employeeId));
  const now = new Date();
  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>계정·역할</h1>
          <p className="muted">
            구성원·리더 역할은 사원 연결과 조직장 직책으로 자동으로 정해집니다. 계정을 눌러 역할을
            주거나 초대·비밀번호 재설정 메일을 보내고 잠금 해제·사용 중지를 합니다.
          </p>
        </div>
        <a className="btn secondary" href="#new-account">
          계정 만들기
        </a>
      </div>

      <div className="table-wrap">
        <table>
          <caption>계정 {data.users.length}개</caption>
          <thead>
            <tr>
              <th scope="col">이메일</th>
              <th scope="col">연결 사원</th>
              <th scope="col">역할</th>
              <th scope="col">상태</th>
            </tr>
          </thead>
          <tbody>
            {data.users.map((u) => {
              const emp = u.employeeId ? byEmployee.get(u.employeeId) : undefined;
              return (
                <tr key={u.id}>
                  <td>
                    <a href={`/settings/accounts/${u.id}`}>{u.email}</a>
                  </td>
                  <td>{emp ? `${emp.empNo} ${emp.name}` : <span className="muted">없음</span>}</td>
                  <td>
                    {[
                      ...(u.employeeId ? [ROLE_NAMES.member] : []),
                      ...u.roles.map((r) => ROLE_NAMES[r.role]),
                    ].join(", ") || <span className="muted">없음</span>}
                  </td>
                  <td>
                    <span className={`badge ${accountStatus(u, now).tone}`}>
                      {accountStatus(u, now).label}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <section className="panel" aria-labelledby="new-account">
        <h2 id="new-account">계정 초대</h2>
        <ActionForm action={createAccountAction} submit="계정 만들기" pending="만드는 중…">
          <p className="muted">계정을 만들면 24시간 동안 유효한 초대 링크를 보냅니다.</p>
          <label htmlFor="email">이메일</label>
          <input id="email" name="email" type="email" maxLength={254} required />
          <label htmlFor="employee">연결할 사원(선택)</label>
          <input
            id="employee"
            name="employee"
            list="employee-options"
            maxLength={160}
            aria-describedby="employee-hint"
            autoComplete="off"
          />
          <datalist id="employee-options">
            {free.map((e) => (
              <option key={e.employeeId} value={`${e.empNo} ${e.name}`} />
            ))}
          </datalist>
          <p id="employee-hint" className="hint">
            사번이나 이름을 입력해 고릅니다. 비우면 사원과 연결하지 않은 계정(시스템 관리자용)이
            됩니다. HR 담당자·경영진은 사원과 연결된 계정만 될 수 있습니다.
          </p>
        </ActionForm>
      </section>
    </main>
  );
}
