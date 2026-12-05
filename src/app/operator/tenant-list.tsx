"use client";

import { useCallback, useEffect, useState } from "react";

type Tenant = {
  tenantId: string;
  name: string;
  openedOn: string;
  timezone: string;
  today: string;
  status: "active" | "scheduled" | "inactive" | "preparing";
  modules: string[];
  headcount: number;
  accounts: number;
  creditsThisMonth: number;
};
type PageData = { items: Tenant[]; total: number; page: number; pageSize: number };

const STATUS_LABELS: Record<Tenant["status"], string> = {
  active: "운영 중",
  scheduled: "예약",
  inactive: "종료",
  preparing: "준비 중",
};

export function OperatorTenantList() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PageData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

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

  return (
    <main className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">HR PLEXUS · OPERATOR</p>
          <h1>고객사</h1>
          <p>운영 상태와 허용된 집계 정보만 표시합니다.</p>
        </div>
        <button className="btn secondary" type="button" onClick={logout}>
          로그아웃
        </button>
      </header>

      <section className="panel form" aria-label="고객사 검색 및 필터">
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
        </select>
      </section>

      <p role="status" aria-live="polite">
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
                    <td>{tenant.headcount.toLocaleString("ko-KR")}</td>
                    <td>{tenant.accounts.toLocaleString("ko-KR")}</td>
                    <td>{tenant.creditsThisMonth.toLocaleString("ko-KR")}</td>
                    <td>{tenant.openedOn}</td>
                  </tr>
                ))}
                {data.items.length === 0 && (
                  <tr>
                    <td colSpan={7}>조건에 맞는 고객사가 없습니다.</td>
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
    </main>
  );
}
