import { listEmployeesForAccounts, listUsers, todayOf } from "@/modules/auth";
import { flattenOrgChart, orgChartAsOf, orgPath } from "@/modules/core-hr";
import { contractAccess } from "@/modules/econtract";
import { ACCESS_LEVELS } from "@/modules/econtract/client";
import { isSubscribed } from "@/modules/subscription";
import { loadShell, ROLE_NAMES } from "../../../shell";
import {
  accountAction,
  assignRoleAction,
  businessAccessAction,
  removeRoleAction,
} from "../../actions";
import { adminView, NOT_ADMIN } from "../../admin";
import { ActionForm } from "../../forms";
import { accountStatus } from "../status";

export const dynamic = "force-dynamic";
export const metadata = { title: "계정 · HR 플랫폼" };

const ASSIGNABLE = [
  { role: "hr", label: "HR 담당자", needsEmployee: true },
  { role: "executive", label: "경영진", needsEmployee: true },
  { role: "sysadmin", label: "시스템 관리자", needsEmployee: false },
  {
    role: "interviewer",
    label: "면접관(채용 담당자가 지원자에게 배정해야 지원서를 봄)",
    needsEmployee: false,
  },
] as const;

// 계정 상세(1-1 D5~D8, 1-6): 역할 관리, 초대/비밀번호 메일, 잠금·사용 상태
export default async function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await adminView(async (tx) => {
    const user = (await listUsers(tx)).find((u) => u.id === id) ?? null;
    if (!user) return { user: null };
    const employee = user.employeeId
      ? ((await listEmployeesForAccounts(tx)).find((e) => e.employeeId === user.employeeId) ?? null)
      : null;
    const chart = await orgChartAsOf(tx, await todayOf(tx));
    const orgs = flattenOrgChart(chart).map((o) => ({
      id: o.id,
      label: (orgPath(chart, o.id) ?? [o.name]).join(" > "),
    }));
    const business = (await isSubscribed(tx, "econtract"))
      ? await contractAccess.of(tx, user.id)
      : null;
    return { user, employee, orgs, business };
  });
  if (!data) {
    return (
      <main className="page">
        <h1>계정</h1>
        <p>{NOT_ADMIN}</p>
      </main>
    );
  }
  const { user } = data;
  const me = (await loadShell()).session.userId;
  if (!user) {
    return (
      <main className="page">
        <p>
          <a href="/settings/accounts">← 계정 목록</a>
        </p>
        <h1>계정을 찾을 수 없습니다</h1>
      </main>
    );
  }
  const orgLabel = new Map(data.orgs?.map((o) => [o.id, o.label]));
  const status = accountStatus(user, new Date());
  const hidden = <input type="hidden" name="userId" value={user.id} />;
  return (
    <main className="page">
      <p>
        <a href="/settings/accounts">← 계정 목록</a>
      </p>
      <h1>{user.email}</h1>
      <dl className="facts">
        <dt>연결 사원</dt>
        <dd>{data.employee ? `${data.employee.empNo} ${data.employee.name}` : "없음"}</dd>
        <dt>상태</dt>
        <dd>
          <span className={`badge ${status.tone}`}>{status.label}</span>
        </dd>
        <dt>만든 날</dt>
        <dd>{user.createdAt.toISOString().slice(0, 10)}</dd>
      </dl>

      <section className="panel" aria-labelledby="roles-title">
        <h2 id="roles-title">역할</h2>
        <p className="muted">
          {user.employeeId ? "구성원 역할은 사원 연결로 자동입니다. " : ""}리더는 조직장 직책으로
          자동으로 정해집니다.
        </p>
        {user.roles.length === 0 ? (
          <p className="muted">지정한 역할이 없습니다.</p>
        ) : (
          <ul className="role-list">
            {user.roles.map((r) => (
              <li key={r.role}>
                <span>
                  <strong>{ROLE_NAMES[r.role]}</strong>
                  {r.role === "hr" && (
                    <span className="muted">
                      {" "}
                      · 범위:{" "}
                      {r.scope === "all"
                        ? "전사"
                        : r.orgIds.map((o) => orgLabel.get(o) ?? "없어진 조직").join(", ")}
                    </span>
                  )}
                </span>
                <ActionForm
                  action={removeRoleAction}
                  submit="빼기"
                  className="inline-form"
                  variant="secondary"
                >
                  {hidden}
                  <input type="hidden" name="role" value={r.role} />
                </ActionForm>
              </li>
            ))}
          </ul>
        )}

        <h3>역할 주기</h3>
        <ActionForm action={assignRoleAction} submit="역할 주기">
          {hidden}
          <fieldset>
            <legend>역할</legend>
            {ASSIGNABLE.map((a) => (
              <label key={a.role} className="choice">
                <input
                  type="radio"
                  name="role"
                  value={a.role}
                  required
                  disabled={a.needsEmployee && !user.employeeId}
                />{" "}
                {a.label}
                {a.needsEmployee && !user.employeeId && (
                  <span className="muted"> (사원 연결 계정만)</span>
                )}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>HR 담당자 범위</legend>
            <label className="choice">
              <input type="radio" name="scope" value="all" defaultChecked /> 전사
            </label>
            <label className="choice">
              <input type="radio" name="scope" value="orgs" /> 지정 조직(하위 조직 포함)
            </label>
            <details>
              <summary>조직 고르기</summary>
              <div className="org-picker">
                {data.orgs?.map((o) => (
                  <label key={o.id} className="choice">
                    <input type="checkbox" name="orgIds" value={o.id} /> {o.label}
                  </label>
                ))}
              </div>
            </details>
            <p className="hint">
              범위는 HR 담당자 역할에만 쓰입니다. 같은 역할을 다시 주면 범위가 바뀝니다.
            </p>
          </fieldset>
        </ActionForm>
      </section>

      {data.business && (
        <section className="panel" aria-labelledby="business-title">
          <h2 id="business-title">업무 계약 권한</h2>
          <p>
            지금:{" "}
            <strong>
              {data.business.level ? ACCESS_LEVELS[data.business.level] : "권한 없음"}
            </strong>
          </p>
          <p className="muted">
            거래처와의 계약을 쓰는 권한입니다. 작성자는 자기가 쓴 계약만, 관리자는 업무 계약 전체를
            봅니다. HR 계약은 이 권한으로 볼 수 없습니다. 권한을 거두면 바로 볼 수 없고, 진행 중인
            계약은 관리자가 이어서 관리합니다.
          </p>
          <p className="muted">
            업무 계약 관리자가 한 명도 없으면 이어받을 사람이 없습니다. 거두기 전에 먼저 지정하세요.
          </p>
          {/* 거둔 뒤에도 결과 안내가 남도록 양식 하나로 주고 거둔다. */}
          <ActionForm action={businessAccessAction} submit="권한 저장">
            {hidden}
            <fieldset>
              <legend>권한</legend>
              {Object.entries(ACCESS_LEVELS).map(([level, label]) => (
                <label key={level} className="choice">
                  <input
                    type="radio"
                    name="level"
                    value={level}
                    required
                    disabled={!data.business?.mayGrant || Boolean(user.disabledAt)}
                  />{" "}
                  {label}
                </label>
              ))}
              <label className="choice">
                <input type="radio" name="level" value="none" required /> 권한 없음(거두기)
              </label>
            </fieldset>
            {user.disabledAt ? (
              <p className="muted">사용 중지된 계정에는 줄 수 없습니다. 거두는 것만 됩니다.</p>
            ) : !data.business.mayGrant ? (
              <p className="muted">
                시스템 관리자가 두 명 이상이면 자기에게 줄 수 없습니다. 다른 시스템 관리자에게
                요청하세요.
              </p>
            ) : (
              user.id === me && (
                <p className="alert warning">
                  시스템 관리자가 한 명뿐이라 자기에게 줄 수 있습니다. 자기에게 준 기록이 감사
                  로그에 남습니다.
                </p>
              )
            )}
          </ActionForm>
        </section>
      )}

      <h2>계정 관리</h2>
      <div className="actions">
        <section>
          <h3>잠금 해제</h3>
          <p className="muted">비밀번호를 5번 틀려 잠긴 계정을 바로 풀어 줍니다.</p>
          <ActionForm action={accountAction} submit="잠금 해제" variant="secondary">
            {hidden}
            <input type="hidden" name="op" value="unlock" />
          </ActionForm>
        </section>
        <section>
          {user.mustChangePassword ? (
            <>
              <h3>초대 메일 다시 보내기</h3>
              <p className="muted">새 링크를 보내면 기존 초대 링크는 사용할 수 없게 됩니다.</p>
              <ActionForm action={accountAction} submit="초대 다시 보내기" variant="secondary">
                {hidden}
                <input type="hidden" name="op" value="invite" />
              </ActionForm>
            </>
          ) : (
            <>
              <h3>비밀번호 재설정</h3>
              <p className="muted">
                24시간 유효한 1회용 링크를 보냅니다. 새 비밀번호를 설정하면 기존 로그인 세션이 모두
                종료됩니다.
              </p>
              <ActionForm
                action={accountAction}
                submit="재설정 메일 보내기"
                confirm="새 비밀번호를 설정하면 기존 로그인 세션이 종료됩니다"
              >
                {hidden}
                <input type="hidden" name="op" value="reset" />
              </ActionForm>
            </>
          )}
        </section>
        <section>
          <h3>2단계 인증 초기화</h3>
          <p>{user.secondFactor ? "등록한 계정입니다." : "등록하지 않은 계정입니다."}</p>
          {user.id !== me ? (
            <>
              <p className="muted">
                휴대폰과 복구코드를 모두 잃어버린 사람의 등록을 지웁니다. 본인에게 직접 요청받았는지
                먼저 확인하세요. 지금 로그인한 곳은 모두 로그아웃됩니다.
              </p>
              <ActionForm
                action={accountAction}
                submit="2단계 인증 초기화"
                variant="danger"
                confirm="본인 요청을 확인했고 2단계 인증 등록을 지웁니다"
              >
                {hidden}
                <input type="hidden" name="op" value="second-factor" />
              </ActionForm>
            </>
          ) : (
            <p className="muted">
              자기 계정은 초기화할 수 없습니다. 복구코드를 쓰거나 다른 시스템 관리자에게 요청하세요.
            </p>
          )}
        </section>
        <section>
          <h3>{user.disabledAt ? "다시 사용" : "사용 중지"}</h3>
          <p className="muted">
            {user.disabledAt
              ? "다시 로그인할 수 있게 합니다."
              : "로그인할 수 없게 하고 지금 로그인한 곳을 모두 로그아웃시킵니다. 계정과 기록은 지우지 않습니다."}
          </p>
          <ActionForm
            action={accountAction}
            submit={user.disabledAt ? "다시 사용" : "사용 중지"}
            variant={user.disabledAt ? undefined : "danger"}
            confirm={user.disabledAt ? undefined : "이 계정을 사용 중지합니다"}
          >
            {hidden}
            <input type="hidden" name="op" value={user.disabledAt ? "enable" : "disable"} />
          </ActionForm>
        </section>
      </div>
    </main>
  );
}
