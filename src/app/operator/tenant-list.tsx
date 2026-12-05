"use client";

import { useCallback, useEffect, useState } from "react";
import { MODULES, type ModuleCode, moduleLabel } from "@/modules/subscription/modules";

type Tenant = {
  tenantId: string;
  name: string;
  nameVersion: number;
  openedOn: string;
  timezone: string;
  today: string;
  status: "active" | "scheduled" | "inactive" | "preparing" | "archived";
  modules: string[];
  headcount: number;
  accounts: number;
  creditsThisMonth: number;
};
type PageData = { items: Tenant[]; total: number; page: number; pageSize: number };
type Subscription = {
  id: string;
  module: ModuleCode;
  startDate: string;
  endDate: string | null;
  version: number;
};
type CreditEntry = {
  id: string;
  kind: "use" | "correction";
  module: ModuleCode;
  feature: string;
  credits: number;
  remaining: number | null;
  month: string;
  occurredAt: string;
  correctsId: string | null;
};
type CreditData = {
  months: { month: string; module: ModuleCode; used: number; corrected: number; total: number }[];
  month: string;
  items: CreditEntry[];
  page: number;
  pageSize: number;
  total: number;
};
type PlannedMutation = {
  key: string;
  body: Record<string, string | number | boolean | null>;
  summary: string;
};

const STATUS_LABELS: Record<Tenant["status"], string> = {
  active: "운영 중",
  scheduled: "예약",
  inactive: "종료",
  preparing: "준비 중",
  archived: "정리 보관",
};

export function OperatorTenantList() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PageData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [subscriptionTenant, setSubscriptionTenant] = useState<Tenant | null>(null);
  const [subscriptions, setSubscriptions] = useState<Subscription[] | null>(null);
  const [subscriptionError, setSubscriptionError] = useState("");
  const [subscriptionNotice, setSubscriptionNotice] = useState("");
  const [subscriptionsLoading, setSubscriptionsLoading] = useState(false);
  const [credits, setCredits] = useState<CreditData | null>(null);
  const [creditMonth, setCreditMonth] = useState("");
  const [creditPage, setCreditPage] = useState(1);
  const [creditSelected, setCreditSelected] = useState<CreditEntry | null>(null);
  const [creditAmount, setCreditAmount] = useState("");
  const [creditReason, setCreditReason] = useState("");
  const [newModule, setNewModule] = useState<ModuleCode>("hris");
  const [newStartDate, setNewStartDate] = useState("");
  const [newEndDate, setNewEndDate] = useState("");
  const [newBasis, setNewBasis] = useState("");
  const [editingPeriod, setEditingPeriod] = useState<Subscription | null>(null);
  const [editingMode, setEditingMode] = useState<"end_change" | "cancel">("end_change");
  const [editEndDate, setEditEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [plannedMutation, setPlannedMutation] = useState<PlannedMutation | null>(null);
  const [reauthPassword, setReauthPassword] = useState("");
  const [reauthCode, setReauthCode] = useState("");
  const [mutationBusy, setMutationBusy] = useState(false);
  const [firstAdminReason, setFirstAdminReason] = useState("");
  const [oneTimePassword, setOneTimePassword] = useState("");
  const [resetPasswordNotice, setResetPasswordNotice] = useState("");
  const [renameName, setRenameName] = useState("");
  const [renameReason, setRenameReason] = useState("");
  const [confirmDuplicateName, setConfirmDuplicateName] = useState(false);
  const [archiveReason, setArchiveReason] = useState("");
  const [archiveTenantId, setArchiveTenantId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ search, status, page: String(page) });
    try {
      const response = await fetch(`/operator/api/tenants?${params}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (response.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      const result = (await response.json()) as PageData & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "목록을 불러오지 못했습니다.");
      setData(result);
    } catch (cause) {
      setData(null);
      setError(cause instanceof Error ? cause.message : "목록을 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [page, search, status]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!oneTimePassword) return;
    const timer = window.setTimeout(() => {
      setOneTimePassword("");
      setResetPasswordNotice(
        "임시 비밀번호 표시 시간이 끝났습니다. 보안상 다시 표시할 수 없습니다.",
      );
    }, 120_000);
    return () => window.clearTimeout(timer);
  }, [oneTimePassword]);

  async function logout() {
    setError("");
    try {
      const response = await fetch("/operator/api/auth/logout", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error("로그아웃하지 못했습니다.");
      window.location.assign("/operator/login");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "로그아웃하지 못했습니다.");
    }
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  async function showSubscriptions(tenant: Tenant) {
    setSubscriptionTenant(tenant);
    setEditingPeriod(null);
    setPlannedMutation(null);
    setOneTimePassword("");
    setResetPasswordNotice("");
    setFirstAdminReason("");
    setRenameName(tenant.name);
    setRenameReason("");
    setConfirmDuplicateName(false);
    setArchiveReason("");
    setArchiveTenantId("");
    setNewStartDate(tenant.today);
    setNewEndDate("");
    setNewBasis("");
    setReason("");
    setSubscriptions(null);
    setCredits(null);
    setCreditSelected(null);
    setCreditPage(1);
    setSubscriptionError("");
    setSubscriptionNotice("");
    setSubscriptionsLoading(true);
    try {
      const response = await fetch(
        `/operator/api/tenants/${encodeURIComponent(tenant.tenantId)}/subscriptions`,
        { cache: "no-store", credentials: "same-origin" },
      );
      if (response.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      const result = (await response.json()) as { items?: Subscription[]; error?: string };
      if (!response.ok || !result.items)
        throw new Error(result.error ?? "구독 기간을 불러오지 못했습니다.");
      setSubscriptions(result.items);
      setEditingPeriod(null);
      await loadCredits(tenant, undefined, 1);
    } catch (cause) {
      setSubscriptionError(
        cause instanceof Error ? cause.message : "구독 기간을 불러오지 못했습니다.",
      );
    } finally {
      setSubscriptionsLoading(false);
    }
  }

  async function loadCredits(tenant: Tenant, month?: string, nextPage = 1) {
    const params = new URLSearchParams({ page: String(nextPage) });
    if (month) params.set("month", month);
    const response = await fetch(
      `/operator/api/tenants/${encodeURIComponent(tenant.tenantId)}/credits?${params}`,
      { cache: "no-store", credentials: "same-origin" },
    );
    if (response.status === 401) {
      window.location.assign("/operator/login");
      return;
    }
    const result = (await response.json()) as CreditData & { error?: string };
    if (!response.ok) throw new Error(result.error ?? "크레딧 내역을 불러오지 못했습니다.");
    setCredits(result);
    setCreditMonth(result.month);
    setCreditPage(result.page);
  }

  function stageMutation(body: PlannedMutation["body"], summary: string) {
    setPlannedMutation({ key: crypto.randomUUID(), body, summary });
    setReauthPassword("");
    setReauthCode("");
    setSubscriptionError("");
    setSubscriptionNotice("");
    setOneTimePassword("");
    setResetPasswordNotice("");
  }

  async function executeMutation() {
    if (!subscriptionTenant || !plannedMutation) return;
    setMutationBusy(true);
    setSubscriptionError("");
    try {
      const reauth = await fetch("/operator/api/auth/reauthenticate", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: reauthPassword, code: reauthCode }),
      });
      if (reauth.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      if (!reauth.ok)
        throw new Error("재인증에 실패했습니다. 비밀번호와 인증 앱 코드를 확인하세요.");
      const resetFirstAdmin = plannedMutation.body.action === "first_admin_password_reset";
      const renameTenant = plannedMutation.body.action === "tenant_name_change";
      const creditCorrection = plannedMutation.body.action === "credit_correct";
      const archiveTenant = plannedMutation.body.action === "tenant_archive";
      const tenantPath = `/operator/api/tenants/${encodeURIComponent(subscriptionTenant.tenantId)}`;
      const endpoint = resetFirstAdmin
        ? `${tenantPath}/first-admin-password-reset`
        : renameTenant
          ? `${tenantPath}/name`
          : creditCorrection
            ? `${tenantPath}/credits`
            : archiveTenant
              ? `${tenantPath}/archive`
              : `${tenantPath}/subscriptions`;
      const response = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "Idempotency-Key": plannedMutation.key },
        body: JSON.stringify(plannedMutation.body),
      });
      if (response.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      const result = (await response.json()) as {
        error?: string;
        status?: "issued" | "already_processed";
        temporaryPassword?: string;
        name?: string;
        version?: number;
      };
      if (!response.ok)
        throw new Error(
          result.error ??
            (resetFirstAdmin
              ? "비밀번호 재발급을 처리하지 못했습니다."
              : renameTenant
                ? "고객사 이름을 변경하지 못했습니다."
                : creditCorrection
                  ? "크레딧 정정을 처리하지 못했습니다."
                  : archiveTenant
                    ? "고객사를 정리 보관하지 못했습니다."
                    : "구독 변경을 처리하지 못했습니다."),
        );
      if (resetFirstAdmin) {
        if (result.status === "issued" && result.temporaryPassword) {
          setOneTimePassword(result.temporaryPassword);
          setResetPasswordNotice(
            "한 번만 표시되는 임시 비밀번호입니다. 별도 확인된 경로로 전달하세요.",
          );
        } else {
          setOneTimePassword("");
          setResetPasswordNotice(
            "이미 처리된 요청입니다. 보안상 임시 비밀번호를 다시 표시하지 않습니다.",
          );
        }
        setPlannedMutation(null);
        setFirstAdminReason("");
        return;
      }
      if (renameTenant) {
        setPlannedMutation(null);
        const updatedTenant = {
          ...subscriptionTenant,
          name: result.name ?? renameName,
          nameVersion: result.version ?? subscriptionTenant.nameVersion + 1,
        };
        setConfirmDuplicateName(false);
        await load();
        await showSubscriptions(updatedTenant);
        setSubscriptionNotice(
          "고객사 표시 이름을 변경했습니다. 조직·증명서 발급기관·기존 PDF는 변경하지 않았습니다.",
        );
        return;
      }
      if (creditCorrection) {
        setPlannedMutation(null);
        setCreditSelected(null);
        setCreditAmount("");
        setCreditReason("");
        await loadCredits(subscriptionTenant, creditMonth, creditPage);
        setSubscriptionNotice(
          "크레딧 반대 기록을 추가했습니다. 원래 사용 기록은 수정되지 않았습니다.",
        );
        return;
      }
      if (archiveTenant) {
        setPlannedMutation(null);
        setSubscriptionTenant(null);
        setSubscriptions(null);
        setCredits(null);
        setArchiveReason("");
        setArchiveTenantId("");
        await load();
        return;
      }
      setPlannedMutation(null);
      await showSubscriptions(subscriptionTenant);
    } catch (cause) {
      setSubscriptionError(
        cause instanceof Error ? cause.message : "구독 변경을 처리하지 못했습니다.",
      );
    } finally {
      setReauthPassword("");
      setReauthCode("");
      setMutationBusy(false);
    }
  }

  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <p className="eyebrow">HR PLEXUS · OPERATOR</p>
          <h1>고객사</h1>
          <p>운영 상태와 허용된 집계 정보만 표시합니다.</p>
        </div>
        <div className="button-row">
          <button className="btn secondary" type="button" onClick={logout}>
            로그아웃
          </button>
        </div>
      </header>

      <section className="filters operator-filters" aria-label="고객사 검색 및 필터">
        <div className="filter-search">
          <label htmlFor="tenant-search">이름 또는 고객사 ID</label>
          <input
            id="tenant-search"
            value={search}
            maxLength={100}
            onChange={(event) => {
              setPage(1);
              setSearch(event.target.value);
            }}
          />
        </div>
        <div className="filter-status">
          <label htmlFor="tenant-status">상태</label>
          <select
            id="tenant-status"
            value={status}
            onChange={(event) => {
              setPage(1);
              setStatus(event.target.value);
            }}
          >
            <option value="all">전체</option>
            <option value="active">운영 중</option>
            <option value="scheduled">예약</option>
            <option value="inactive">종료</option>
            <option value="preparing">준비 중</option>
            <option value="archived">정리 보관</option>
          </select>
        </div>
      </section>

      <p className="list-summary" role="status" aria-live="polite">
        {loading ? "불러오는 중…" : data ? `총 ${data.total}개 고객사` : error}
      </p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      {data && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">고객사</th>
                  <th scope="col">상태</th>
                  <th scope="col">구독 모듈</th>
                  <th scope="col">재직 인원</th>
                  <th scope="col">계정 수</th>
                  <th scope="col">이번 달 크레딧</th>
                  <th scope="col">개통일</th>
                  <th scope="col">구독 관리</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((tenant) => (
                  <tr key={tenant.tenantId}>
                    <th scope="row">
                      <strong>{tenant.name}</strong>
                      <small>{tenant.tenantId}</small>
                    </th>
                    <td>{STATUS_LABELS[tenant.status]}</td>
                    <td>{tenant.modules.length ? tenant.modules.join(", ") : "—"}</td>
                    <td className="num">{tenant.headcount.toLocaleString("ko-KR")}</td>
                    <td className="num">{tenant.accounts.toLocaleString("ko-KR")}</td>
                    <td className="num">{tenant.creditsThisMonth.toLocaleString("ko-KR")}</td>
                    <td>{tenant.openedOn}</td>
                    <td>
                      {tenant.status === "archived" ? (
                        <span>보관됨</span>
                      ) : (
                        <button
                          className="btn secondary"
                          type="button"
                          onClick={() => void showSubscriptions(tenant)}
                        >
                          기간 보기
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {data.items.length === 0 && (
                  <tr>
                    <td colSpan={8}>조건에 맞는 고객사가 없습니다.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <nav className="pagination" aria-label="고객사 목록 페이지">
            <button
              className="btn secondary"
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage(page - 1)}
            >
              이전
            </button>
            <span>
              {page} / {pages}
            </span>
            <button
              className="btn secondary"
              type="button"
              disabled={page >= pages || loading}
              onClick={() => setPage(page + 1)}
            >
              다음
            </button>
          </nav>
        </>
      )}

      {subscriptionTenant && (
        <section className="panel" aria-labelledby="subscription-heading" aria-live="polite">
          <div className="page-head">
            <div>
              <h2 id="subscription-heading">구독 기간</h2>
              <p>
                {subscriptionTenant.name} · {subscriptionTenant.tenantId}
              </p>
            </div>
            <button
              className="btn secondary"
              type="button"
              onClick={() => {
                setSubscriptionTenant(null);
                setSubscriptions(null);
                setSubscriptionError("");
                setOneTimePassword("");
                setResetPasswordNotice("");
              }}
            >
              닫기
            </button>
          </div>
          {subscriptionsLoading && <p role="status">불러오는 중…</p>}
          {subscriptionError && (
            <p className="alert" role="alert">
              {subscriptionError}
            </p>
          )}
          {subscriptionNotice && <p role="status">{subscriptionNotice}</p>}
          {subscriptions && (
            <>
              {subscriptions.length ? (
                <ul>
                  {subscriptions.map((period) => (
                    <li key={period.id}>
                      <strong>{moduleLabel(period.module)}</strong>: {period.startDate} ~{" "}
                      {period.endDate ?? "종료일 없음"} (버전 {period.version})
                      <div className="button-row">
                        <button
                          className="btn secondary"
                          type="button"
                          disabled={
                            period.endDate !== null && period.endDate < subscriptionTenant.today
                          }
                          onClick={() => {
                            setEditingPeriod(period);
                            setEditingMode("end_change");
                            setEditEndDate(period.endDate ?? "");
                            setReason("");
                            setPlannedMutation(null);
                          }}
                        >
                          종료일 변경
                        </button>
                        {period.startDate > subscriptionTenant.today && (
                          <button
                            className="btn secondary"
                            type="button"
                            onClick={() => {
                              setEditingPeriod(period);
                              setEditingMode("cancel");
                              setReason("");
                              setPlannedMutation(null);
                            }}
                          >
                            예약 취소
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>등록된 구독 기간이 없습니다.</p>
              )}

              <details className="panel">
                <summary>고객사 표시 이름 변경</summary>
                <p>
                  표시 이름만 바꿉니다. 고객사 ID, 시간대, 최초 관리자, 조직 이력, 증명서 발급기관
                  및 이미 발급된 PDF는 변경하지 않습니다. 동명이름 가능성과 개인정보 미입력 여부를
                  확인하세요.
                </p>
                <div className="form">
                  <p>
                    현재 이름: {subscriptionTenant.name} · 예상 버전{" "}
                    {subscriptionTenant.nameVersion}
                  </p>
                  <label htmlFor="tenant-display-name">새 표시 이름 (1~100자)</label>
                  <input
                    id="tenant-display-name"
                    maxLength={100}
                    value={renameName}
                    onChange={(event) => setRenameName(event.target.value)}
                  />
                  <label htmlFor="tenant-rename-reason">변경 사유 (개인정보 입력 금지)</label>
                  <input
                    id="tenant-rename-reason"
                    maxLength={1000}
                    value={renameReason}
                    onChange={(event) => setRenameReason(event.target.value)}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmDuplicateName}
                      onChange={(event) => setConfirmDuplicateName(event.target.checked)}
                    />
                    같은 이름 고객사가 있더라도 다른 회사임을 확인했습니다.
                  </label>
                  <button
                    className="btn secondary"
                    type="button"
                    disabled={!renameName.trim() || !renameReason.trim()}
                    onClick={() =>
                      stageMutation(
                        {
                          action: "tenant_name_change",
                          name: renameName,
                          reason: renameReason,
                          expectedVersion: subscriptionTenant.nameVersion,
                          confirmDuplicateName,
                        },
                        `표시 이름 ${subscriptionTenant.name} → ${renameName} · 예상 버전 ${subscriptionTenant.nameVersion}`,
                      )
                    }
                  >
                    이름 변경 내용 확인
                  </button>
                </div>
              </details>

              <details className="panel">
                <summary>AI 크레딧 점검·바로잡기</summary>
                <p>
                  사용자 ID·이메일·정정 사유·미등록 기능명은 표시하지 않습니다. 원래 사용 기록은
                  수정하거나 삭제하지 않습니다.
                </p>
                {credits && (
                  <>
                    <label htmlFor="credit-month">청구 월</label>
                    <select
                      id="credit-month"
                      value={creditMonth}
                      onChange={(event) => {
                        setCreditSelected(null);
                        void loadCredits(subscriptionTenant, event.target.value, 1).catch(
                          (cause: unknown) =>
                            setSubscriptionError(
                              cause instanceof Error
                                ? cause.message
                                : "크레딧 내역을 불러오지 못했습니다.",
                            ),
                        );
                      }}
                    >
                      {[...new Set(credits.months.map((row) => row.month).concat(credits.month))]
                        .sort((a, b) => b.localeCompare(a))
                        .map((month) => (
                          <option key={month} value={month}>
                            {month}
                          </option>
                        ))}
                    </select>
                    <div className="table-wrap">
                      <table>
                        <caption>{creditMonth} 모듈별 크레딧 합계</caption>
                        <thead>
                          <tr>
                            <th scope="col">모듈</th>
                            <th scope="col">사용</th>
                            <th scope="col">정정</th>
                            <th scope="col">합계</th>
                          </tr>
                        </thead>
                        <tbody>
                          {credits.months
                            .filter((row) => row.month === creditMonth)
                            .map((row) => (
                              <tr key={`${row.month}:${row.module}`}>
                                <th scope="row">{moduleLabel(row.module)}</th>
                                <td>{row.used}</td>
                                <td>{row.corrected}</td>
                                <td>{row.total}</td>
                              </tr>
                            ))}
                          {!credits.months.some((row) => row.month === creditMonth) && (
                            <tr>
                              <td colSpan={4}>이 달의 크레딧 기록이 없습니다.</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    <div className="table-wrap">
                      <table>
                        <caption>
                          {creditMonth} 크레딧 최소 내역 · {credits.total}건
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">일시</th>
                            <th scope="col">모듈</th>
                            <th scope="col">종류</th>
                            <th scope="col">기능</th>
                            <th scope="col">크레딧</th>
                            <th scope="col">바로잡기</th>
                          </tr>
                        </thead>
                        <tbody>
                          {credits.items.map((entry) => {
                            const remaining = entry.remaining ?? 0;
                            return (
                              <tr key={entry.id}>
                                <td>{new Date(entry.occurredAt).toLocaleString()}</td>
                                <td>{moduleLabel(entry.module)}</td>
                                <td>{entry.kind === "use" ? "사용" : "정정"}</td>
                                <td>{entry.feature}</td>
                                <td>{entry.credits}</td>
                                <td>
                                  {entry.kind === "use" && remaining > 0 ? (
                                    <button
                                      className="btn secondary"
                                      type="button"
                                      onClick={() => {
                                        setCreditSelected(entry);
                                        setCreditAmount(String(remaining));
                                        setCreditReason("");
                                        setPlannedMutation(null);
                                      }}
                                    >
                                      남은 {remaining} 정정
                                    </button>
                                  ) : entry.kind === "use" ? (
                                    `남은 ${remaining}`
                                  ) : (
                                    "—"
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                          {credits.items.length === 0 && (
                            <tr>
                              <td colSpan={6}>표시할 크레딧 내역이 없습니다.</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    <nav className="pagination" aria-label="크레딧 내역 페이지">
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={creditPage <= 1}
                        onClick={() =>
                          void loadCredits(subscriptionTenant, creditMonth, creditPage - 1)
                        }
                      >
                        이전
                      </button>
                      <span>
                        {creditPage} / {Math.max(1, Math.ceil(credits.total / 50))}
                      </span>
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={creditPage >= Math.max(1, Math.ceil(credits.total / 50))}
                        onClick={() =>
                          void loadCredits(subscriptionTenant, creditMonth, creditPage + 1)
                        }
                      >
                        다음
                      </button>
                    </nav>
                  </>
                )}
                {creditSelected && (
                  <section className="panel form" aria-label="크레딧 정정 확인">
                    <h3>
                      {moduleLabel(creditSelected.module)} · {creditSelected.month} 기록 바로잡기
                    </h3>
                    <p>
                      기록 ID {creditSelected.id} · 원 기록 {creditSelected.credits} · 원래 달
                      합계에 반영
                    </p>
                    <label htmlFor="credit-correction-amount">정정 크레딧 (남은 수량 이내)</label>
                    <input
                      id="credit-correction-amount"
                      type="number"
                      min={1}
                      max={creditSelected.remaining ?? 0}
                      value={creditAmount}
                      onChange={(event) => setCreditAmount(event.target.value)}
                    />
                    <label htmlFor="credit-correction-reason">
                      정정 사유 (최대 2,000자, 개인정보 입력 금지)
                    </label>
                    <textarea
                      id="credit-correction-reason"
                      maxLength={2000}
                      value={creditReason}
                      onChange={(event) => setCreditReason(event.target.value)}
                    />
                    <button
                      className="btn secondary"
                      type="button"
                      disabled={
                        !creditReason.trim() ||
                        Number(creditAmount) < 1 ||
                        !Number.isSafeInteger(Number(creditAmount))
                      }
                      onClick={() =>
                        stageMutation(
                          {
                            action: "credit_correct",
                            usageId: creditSelected.id,
                            credits: Number(creditAmount),
                            expectedRemaining: creditSelected.remaining ?? 0,
                            reason: creditReason,
                          },
                          `기록 ${creditSelected.id}에서 ${creditAmount} 크레딧 반대 기록 추가 · 사유 ${creditReason}`,
                        )
                      }
                    >
                      정정 내용 확인
                    </button>
                  </section>
                )}
              </details>

              {subscriptionTenant.status !== "archived" && (
                <details className="panel">
                  <summary>잘못 개통한 고객사 정리 보관</summary>
                  <p>
                    물리 삭제나 일반 해지가 아닙니다. 개통 직후의 엄격한 초기 흔적만 허용하며, 사용
                    이력·구독·세션·추가 데이터가 확인되거나 판단이 불확실하면 서버가 거부합니다.
                    감사와 원본은 보존되고 복원/이메일 재사용은 지원하지 않습니다.
                  </p>
                  <div className="form">
                    <label htmlFor="tenant-archive-reason">정리 사유 (개인정보 입력 금지)</label>
                    <textarea
                      id="tenant-archive-reason"
                      maxLength={2000}
                      value={archiveReason}
                      onChange={(event) => setArchiveReason(event.target.value)}
                    />
                    <label htmlFor="tenant-archive-id">
                      확인을 위해 고객사 ID를 다시 입력하세요
                    </label>
                    <input
                      id="tenant-archive-id"
                      value={archiveTenantId}
                      onChange={(event) => setArchiveTenantId(event.target.value)}
                    />
                    <button
                      className="btn secondary"
                      type="button"
                      disabled={
                        !archiveReason.trim() || archiveTenantId !== subscriptionTenant.tenantId
                      }
                      onClick={() =>
                        stageMutation(
                          {
                            action: "tenant_archive",
                            reason: archiveReason,
                            confirmTenantId: archiveTenantId,
                          },
                          `고객사 정리 보관 · ${subscriptionTenant.name} · ${subscriptionTenant.tenantId} · 사유 ${archiveReason}`,
                        )
                      }
                    >
                      정리 보관 내용 확인
                    </button>
                  </div>
                </details>
              )}

              {editingPeriod && (
                <section className="panel form" aria-label="구독 종료일 변경">
                  <h3>
                    {moduleLabel(editingPeriod.module)}{" "}
                    {editingMode === "cancel" ? "예약 취소" : "종료일 변경"}
                  </h3>
                  <p>
                    현재 종료일: {editingPeriod.endDate ?? "종료일 없음"} · 예상 버전{" "}
                    {editingPeriod.version}
                  </p>
                  {editingMode === "end_change" && (
                    <>
                      <label htmlFor="subscription-end-date">새 종료일 (비우면 종료일 없음)</label>
                      <input
                        id="subscription-end-date"
                        type="date"
                        min={subscriptionTenant.today}
                        value={editEndDate}
                        onChange={(event) => setEditEndDate(event.target.value)}
                      />
                    </>
                  )}
                  {editingMode === "cancel" && (
                    <p>시작 예정일 {editingPeriod.startDate}의 예약을 취소합니다.</p>
                  )}
                  <label htmlFor="subscription-reason">변경 사유</label>
                  <input
                    id="subscription-reason"
                    maxLength={1000}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                  <div className="button-row">
                    <button
                      className="btn"
                      type="button"
                      disabled={!reason.trim()}
                      onClick={() => {
                        if (editingMode === "cancel") {
                          stageMutation(
                            {
                              action: "cancel",
                              subscriptionId: editingPeriod.id,
                              reason,
                              expectedVersion: editingPeriod.version,
                            },
                            `${moduleLabel(editingPeriod.module)} 예약 취소 (${editingPeriod.startDate}) · 사유 ${reason}`,
                          );
                          return;
                        }
                        stageMutation(
                          {
                            action: "end_change",
                            subscriptionId: editingPeriod.id,
                            endDate: editEndDate || null,
                            reason,
                            expectedVersion: editingPeriod.version,
                          },
                          `${moduleLabel(editingPeriod.module)} 종료일 ${editingPeriod.endDate ?? "없음"} → ${editEndDate || "없음"} · 사유 ${reason}`,
                        );
                      }}
                    >
                      {editingMode === "cancel" ? "취소 내용 확인" : "변경 내용 확인"}
                    </button>
                    <button
                      className="btn secondary"
                      type="button"
                      onClick={() => setEditingPeriod(null)}
                    >
                      취소
                    </button>
                  </div>
                </section>
              )}

              <details className="panel">
                <summary>구독 기간 추가</summary>
                <div className="form">
                  <label htmlFor="subscription-module">업무 모듈</label>
                  <select
                    id="subscription-module"
                    value={newModule}
                    onChange={(event) => setNewModule(event.target.value as ModuleCode)}
                  >
                    {MODULES.map((module) => (
                      <option key={module.code} value={module.code}>
                        {module.label}
                      </option>
                    ))}
                  </select>
                  <label htmlFor="subscription-start-date">시작일</label>
                  <input
                    id="subscription-start-date"
                    type="date"
                    min={subscriptionTenant.today}
                    value={newStartDate}
                    onChange={(event) => setNewStartDate(event.target.value)}
                  />
                  <label htmlFor="subscription-new-end-date">종료일 (선택)</label>
                  <input
                    id="subscription-new-end-date"
                    type="date"
                    min={newStartDate || subscriptionTenant.today}
                    value={newEndDate}
                    onChange={(event) => setNewEndDate(event.target.value)}
                  />
                  <label htmlFor="subscription-basis">계약 근거</label>
                  <input
                    id="subscription-basis"
                    maxLength={1000}
                    value={newBasis}
                    onChange={(event) => setNewBasis(event.target.value)}
                  />
                  <button
                    className="btn"
                    type="button"
                    disabled={!newStartDate || !newBasis.trim()}
                    onClick={() =>
                      stageMutation(
                        {
                          action: "start",
                          module: newModule,
                          startDate: newStartDate,
                          endDate: newEndDate || null,
                          basis: newBasis,
                          expectedVersion: 0,
                        },
                        `${moduleLabel(newModule)} 시작 ${newStartDate} · 종료 ${newEndDate || "없음"} · 계약 근거 ${newBasis}`,
                      )
                    }
                  >
                    추가 내용 확인
                  </button>
                </div>
              </details>

              <details className="panel">
                <summary>최초 관리자 임시 비밀번호 재발급</summary>
                <p>
                  개통 당시 연결된 활성 시스템 관리자(사원 미연결)에게만 적용됩니다. 이메일은
                  표시하거나 발송하지 않습니다. 개인정보를 사유에 입력하지 마세요.
                </p>
                <div className="form">
                  <label htmlFor="first-admin-reset-reason">재발급 사유</label>
                  <input
                    id="first-admin-reset-reason"
                    maxLength={1000}
                    value={firstAdminReason}
                    onChange={(event) => setFirstAdminReason(event.target.value)}
                  />
                  <button
                    className="btn secondary"
                    type="button"
                    disabled={!firstAdminReason.trim()}
                    onClick={() =>
                      stageMutation(
                        { action: "first_admin_password_reset", reason: firstAdminReason },
                        "개통 당시 최초 시스템 관리자에게 임시 비밀번호 재발급",
                      )
                    }
                  >
                    재발급 내용 확인
                  </button>
                </div>
              </details>
              {resetPasswordNotice && (
                <section className="panel" aria-live="polite">
                  <p>{resetPasswordNotice}</p>
                  {oneTimePassword && (
                    <output aria-label="한 번만 표시되는 임시 비밀번호">{oneTimePassword}</output>
                  )}
                </section>
              )}
            </>
          )}

          {plannedMutation && (
            <section className="panel form" aria-labelledby="mutation-confirm-heading">
              <h3 id="mutation-confirm-heading">변경 전 최종 확인</h3>
              <p>
                대상 고객사: {subscriptionTenant.name} · {subscriptionTenant.tenantId}
              </p>
              <p>{plannedMutation.summary}</p>
              <p>예상 버전: {plannedMutation.body.expectedVersion}</p>
              <p>
                재인증 후 5분 안에 한 번만 처리됩니다. 같은 요청 재시도는 중복 적용되지 않습니다.
              </p>
              <label htmlFor="operator-reauth-password">운영사 비밀번호</label>
              <input
                id="operator-reauth-password"
                type="password"
                autoComplete="current-password"
                value={reauthPassword}
                onChange={(event) => setReauthPassword(event.target.value)}
              />
              <label htmlFor="operator-reauth-code">인증 앱 6자리 코드</label>
              <input
                id="operator-reauth-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={reauthCode}
                onChange={(event) => setReauthCode(event.target.value.replace(/\D/g, ""))}
              />
              <div className="button-row">
                <button
                  className="btn"
                  type="button"
                  disabled={mutationBusy || !reauthPassword || !/^\d{6}$/.test(reauthCode)}
                  onClick={() => void executeMutation()}
                >
                  {mutationBusy ? "처리 중…" : "재인증 후 변경 실행"}
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  disabled={mutationBusy}
                  onClick={() => setPlannedMutation(null)}
                >
                  돌아가기
                </button>
              </div>
            </section>
          )}
        </section>
      )}
    </main>
  );
}
