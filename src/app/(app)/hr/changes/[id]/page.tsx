import { getDb } from "@/db/client";
import { AccessDeniedError, todayOf, withSession } from "@/modules/auth";
import { CoreHrError, changeDetail, findWarnings } from "@/modules/core-hr";
import { ActionForm } from "../../../settings/forms";
import { formatAt, loadShell } from "../../../shell";
import { addLineAction, decideAction, removeLineAction } from "../../actions";
import { codeOptions, employeeOptions, orgOptions, STATUS_TONE } from "../../options";

export const dynamic = "force-dynamic";
export const metadata = { title: "발령 · HR 플랫폼" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Option = { id: string; label: string };

function Select({
  name,
  label,
  options,
  empty,
}: {
  name: string;
  label: string;
  options: Option[];
  empty: string;
}) {
  return (
    <label className="field">
      {label}
      <select name={name} defaultValue="">
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// 발령 상세(1-2 E6·E7): 내용 보기·넣기·빼기, 확정·반려, 효력일 전 취소
export default async function ChangePage({ params }: { params: Promise<{ id: string }> }) {
  const shell = await loadShell();
  const { id } = await params;
  if (!UUID.test(id)) {
    return (
      <main className="page">
        <h1>발령을 찾을 수 없습니다</h1>
      </main>
    );
  }
  const data = await withSession(getDb(), shell.session, async (tx) => {
    const detail = await changeDetail(tx, id);
    const date = detail.change.effectiveDate;
    const pending = detail.change.status === "pending";
    return {
      ...detail,
      today: await todayOf(tx),
      warnings: pending ? await findWarnings(tx, id) : [],
      orgChoices: pending ? await orgOptions(tx, date) : [],
      codes: pending ? await codeOptions(tx, date) : null,
      people: detail.people,
      employees: pending ? await employeeOptions(tx, date) : [],
    };
  }).catch((error: unknown) => {
    if (error instanceof AccessDeniedError || error instanceof CoreHrError) return null;
    throw error;
  });
  if (!data) {
    return (
      <main className="page">
        <p>
          <a href="/hr/changes">← 발령</a>
        </p>
        <h1>볼 수 없는 발령</h1>
        <p>HR 담당자만 볼 수 있거나 없는 발령입니다.</p>
      </main>
    );
  }
  const c = data.change;
  const pending = c.status === "pending";
  const kind = c.kind;
  const peopleLines = kind === "hire" || kind === "batch";
  const actionLines = kind === "personnel" || kind === "batch";
  const orgLines = (kind === "org" || kind === "batch") && shell.hrAll;
  const hidden = <input type="hidden" name="changeId" value={c.id} />;
  const codes = data.codes;
  const nonRoot = data.orgChoices.filter((o) => !o.isRoot);
  const empList = (
    <>
      <label className="field">
        사원
        <input
          name="employee"
          list="employee-options"
          required
          autoComplete="off"
          maxLength={160}
        />
      </label>
    </>
  );
  return (
    <main className="page wide">
      <p>
        <a href="/hr/changes">← 발령</a>
      </p>
      <div className="page-head">
        <div>
          <h1>{c.title || c.kindLabel}</h1>
          <p>
            <span className={`badge ${STATUS_TONE[c.status] ?? ""}`}>{c.statusLabel}</span>{" "}
            <span className="muted">
              {c.kindLabel} · 효력일 {c.effectiveDate} · 작성 {c.createdByEmail ?? "시스템"}{" "}
              {formatAt(c.createdAt, shell.timezone).slice(0, 16)}
              {c.decidedAt &&
                ` · 처리 ${c.decidedByEmail ?? ""} ${formatAt(c.decidedAt, shell.timezone).slice(0, 16)}`}
            </span>
          </p>
        </div>
      </div>

      {data.warnings.length > 0 && (
        <div className="alert warning" role="status">
          <p>확정 전에 확인하세요.</p>
          <ul>
            {data.warnings.map((w) => (
              <li key={`${w.employeeId}-${w.otherChangeId}`}>
                {data.people.find((p) => p.employeeId === w.employeeId)?.name ?? "사원"}:{" "}
                {w.message} <a href={`/hr/changes/${w.otherChangeId}`}>다른 발령 보기</a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.hiddenCount > 0 && (
        <p className="notice">권한 범위 밖 사원 {data.hiddenCount}명의 내용은 보이지 않습니다.</p>
      )}

      <section className="panel" aria-labelledby="lines">
        <h2 id="lines">내용</h2>
        {data.people.length === 0 && data.orgs.length === 0 && (
          <p className="empty">아직 넣은 내용이 없습니다. 아래에서 넣으세요.</p>
        )}
        {data.orgs.map((o) => (
          <div key={o.orgId} className="line">
            <div>
              <strong>{o.name}</strong> <span className="muted">{o.code}</span>
              <ul>
                {o.lines.map((l) => (
                  <li key={l.label}>
                    {l.label}: {l.value}
                  </li>
                ))}
              </ul>
            </div>
            {pending && shell.hrAll && (
              <ActionForm
                action={removeLineAction}
                submit="빼기"
                className="inline-form"
                variant="secondary"
              >
                {hidden}
                <input type="hidden" name="orgId" value={o.orgId} />
              </ActionForm>
            )}
          </div>
        ))}
        {data.people.map((p) => (
          <div key={p.employeeId} className="line">
            <div>
              <strong>{p.name}</strong> <span className="muted">{p.empNo}</span>
              {p.isHire && <span className="badge info">입사</span>}
              <ul>
                {p.lines.map((l) => (
                  <li key={`${l.label}-${l.value}`}>
                    {l.label}: {l.value}
                  </li>
                ))}
              </ul>
            </div>
            {pending && (
              <ActionForm
                action={removeLineAction}
                submit="빼기"
                className="inline-form"
                variant="secondary"
              >
                {hidden}
                <input type="hidden" name="employeeId" value={p.employeeId} />
              </ActionForm>
            )}
          </div>
        ))}
      </section>

      {pending && codes && (
        <section className="panel" aria-labelledby="add">
          <h2 id="add">내용 넣기</h2>
          <datalist id="employee-options">
            {data.employees.map((e) => (
              <option key={e.id} value={e.label} />
            ))}
          </datalist>
          {peopleLines && (
            <details open={kind === "hire"}>
              <summary>입사</summary>
              <ActionForm action={addLineAction} submit="입사 넣기" className="form grid-form">
                {hidden}
                <input type="hidden" name="line" value="hire" />
                <label className="field">
                  이름
                  <input name="name" required maxLength={100} />
                </label>
                <label className="field">
                  사번(비우면 자동)
                  <input name="empNo" maxLength={50} />
                </label>
                <Select name="orgId" label="소속" options={nonRoot} empty="고르세요" />
                <Select name="gradeId" label="직급" options={codes.grade} empty="없음" />
                <Select name="positionId" label="직위" options={codes.position} empty="없음" />
                <Select name="dutyId" label="직책" options={codes.duty} empty="없음" />
                <Select
                  name="employmentTypeId"
                  label="고용형태"
                  options={codes.employment_type}
                  empty="없음"
                />
                <Select name="jobId" label="직무" options={codes.job} empty="없음" />
              </ActionForm>
            </details>
          )}
          {actionLines && (
            <>
              <details open={kind === "personnel"}>
                <summary>인사 발령(승진·전보·직책·고용형태·직무)</summary>
                <ActionForm
                  action={addLineAction}
                  submit="인사 발령 넣기"
                  className="form grid-form"
                >
                  {hidden}
                  <input type="hidden" name="line" value="personnel" />
                  {empList}
                  <Select name="orgId" label="새 소속" options={nonRoot} empty="그대로" />
                  <Select name="gradeId" label="새 직급" options={codes.grade} empty="그대로" />
                  <Select
                    name="positionId"
                    label="새 직위"
                    options={codes.position}
                    empty="그대로"
                  />
                  <label className="field">
                    새 직책
                    <select name="dutyId" defaultValue="">
                      <option value="">그대로</option>
                      <option value="none">해제</option>
                      {codes.duty.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Select
                    name="employmentTypeId"
                    label="새 고용형태"
                    options={codes.employment_type}
                    empty="그대로"
                  />
                  <Select name="jobId" label="새 직무" options={codes.job} empty="그대로" />
                </ActionForm>
                <p className="hint">
                  바꾸는 항목만 고르세요. 소속을 바꾸면 직책은 자동으로 해제됩니다.
                </p>
              </details>
              <details>
                <summary>휴직</summary>
                <ActionForm action={addLineAction} submit="휴직 넣기" className="form grid-form">
                  {hidden}
                  <input type="hidden" name="line" value="leave" />
                  {empList}
                  <label className="field">
                    휴직 마지막 날
                    <input type="date" name="leaveEndDate" required />
                  </label>
                </ActionForm>
                <p className="hint">마지막 날 다음 날부터 자동으로 재직 상태가 됩니다.</p>
              </details>
              <details>
                <summary>복직(예정보다 일찍)</summary>
                <ActionForm action={addLineAction} submit="복직 넣기" className="form grid-form">
                  {hidden}
                  <input type="hidden" name="line" value="return" />
                  {empList}
                </ActionForm>
              </details>
              <details>
                <summary>퇴사</summary>
                <ActionForm
                  action={addLineAction}
                  submit="퇴사 넣기"
                  className="form grid-form"
                  variant="danger"
                >
                  {hidden}
                  <input type="hidden" name="line" value="terminate" />
                  {empList}
                </ActionForm>
                <p className="hint">
                  효력일부터 퇴사(전날이 마지막 근무일)이며, 그날부터 계정으로 로그인할 수 없습니다.
                </p>
              </details>
              <details>
                <summary>겸직 시작·끝</summary>
                <ActionForm action={addLineAction} submit="겸직 넣기" className="form grid-form">
                  {hidden}
                  <input type="hidden" name="line" value="concurrent" />
                  {empList}
                  <Select name="orgId" label="겸직 조직" options={nonRoot} empty="고르세요" />
                  <Select name="dutyId" label="겸직 직책" options={codes.duty} empty="없음" />
                  <label className="field">
                    끝나는 날(선택)
                    <input type="date" name="endDate" />
                  </label>
                </ActionForm>
                <ActionForm
                  action={addLineAction}
                  submit="겸직 끝 넣기"
                  className="form grid-form"
                  variant="secondary"
                >
                  {hidden}
                  <input type="hidden" name="line" value="concurrent-end" />
                  {empList}
                  <Select name="orgId" label="끝낼 겸직 조직" options={nonRoot} empty="고르세요" />
                </ActionForm>
              </details>
            </>
          )}
          {orgLines && (
            <>
              <details open={kind === "org"}>
                <summary>조직 신설</summary>
                <ActionForm action={addLineAction} submit="신설 넣기" className="form grid-form">
                  {hidden}
                  <input type="hidden" name="line" value="org-create" />
                  <label className="field">
                    조직 이름
                    <input name="name" required maxLength={100} />
                  </label>
                  <label className="field">
                    조직 코드(비우면 자동)
                    <input name="code" maxLength={50} />
                  </label>
                  <Select name="parentId" label="상위 조직" options={nonRoot} empty="회사 직속" />
                  <Select name="unitId" label="조직 단위" options={codes.org_unit} empty="없음" />
                  <label className="field">
                    구분
                    <select name="kind" defaultValue="regular">
                      <option value="regular">상설</option>
                      <option value="temporary">한시 조직</option>
                    </select>
                  </label>
                </ActionForm>
              </details>
              <details>
                <summary>조직 이름·상위·단위 변경</summary>
                <ActionForm action={addLineAction} submit="변경 넣기" className="form grid-form">
                  {hidden}
                  <input type="hidden" name="line" value="org-update" />
                  <Select name="orgId" label="조직" options={nonRoot} empty="고르세요" />
                  <label className="field">
                    새 이름
                    <input name="name" maxLength={100} />
                  </label>
                  <Select name="parentId" label="새 상위 조직" options={nonRoot} empty="그대로" />
                  <Select
                    name="unitId"
                    label="새 조직 단위"
                    options={codes.org_unit}
                    empty="그대로"
                  />
                </ActionForm>
              </details>
              <details>
                <summary>조직 폐지</summary>
                <ActionForm
                  action={addLineAction}
                  submit="폐지 넣기"
                  className="form grid-form"
                  variant="danger"
                >
                  {hidden}
                  <input type="hidden" name="line" value="org-close" />
                  <Select name="orgId" label="폐지할 조직" options={nonRoot} empty="고르세요" />
                </ActionForm>
                <p className="hint">효력일에 남은 인원이나 하위 조직이 있으면 확정되지 않습니다.</p>
              </details>
            </>
          )}
        </section>
      )}

      <section className="panel" aria-labelledby="decide">
        <h2 id="decide">처리</h2>
        {pending ? (
          <div className="inline-row">
            <ActionForm
              action={decideAction}
              submit="확정"
              pending="확정 중…"
              className="inline-form"
            >
              {hidden}
              <input type="hidden" name="op" value="confirm" />
            </ActionForm>
            <ActionForm
              action={decideAction}
              submit="반려"
              className="inline-form"
              variant="secondary"
            >
              {hidden}
              <input type="hidden" name="op" value="reject" />
            </ActionForm>
          </div>
        ) : c.status === "confirmed" && c.effectiveDate > data.today ? (
          <ActionForm
            action={decideAction}
            submit="확정 취소"
            variant="danger"
            confirm="효력일 전이라 취소할 수 있습니다. 이 발령 전체를 취소합니다"
          >
            {hidden}
            <input type="hidden" name="op" value="cancel" />
          </ActionForm>
        ) : (
          <p className="muted">
            {c.status === "confirmed"
              ? "효력일이 지난 확정 발령은 취소할 수 없습니다. 되돌리려면 새 발령을 내거나 사원 화면에서 정정하세요."
              : "처리가 끝난 건입니다."}
          </p>
        )}
      </section>
    </main>
  );
}
