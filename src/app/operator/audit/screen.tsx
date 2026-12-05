"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type Entry = {
  id: string;
  actorId: string | null;
  action: string;
  targetId: string | null;
  createdAt: string;
};
type Data = { items: Entry[]; total: number; page: number; pageSize: number };

export function OperatorAudit() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/operator/api/audit?page=${page}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (response.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      const result = (await response.json()) as Data & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "감사 기록을 불러오지 못했습니다.");
      setData(result);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "감사 기록을 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [page]);
  useEffect(() => {
    void load();
  }, [load]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <main className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">HR PLEXUS · OPERATOR</p>
          <h1>운영사 감사</h1>
          <p>추가 전용 · 50건씩 · 내보내기 없음. 이 화면의 열람도 기록됩니다.</p>
        </div>
        <Link className="btn secondary" href="/operator">
          고객사로
        </Link>
      </header>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {loading && <p role="status">불러오는 중…</p>}
      {data && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">시각</th>
                  <th scope="col">처리자 ID</th>
                  <th scope="col">행위</th>
                  <th scope="col">대상 ID</th>
                  <th scope="col">기록 ID</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((entry) => (
                  <tr key={entry.id}>
                    <td>{new Date(entry.createdAt).toLocaleString("ko-KR")}</td>
                    <td>{entry.actorId ?? "—"}</td>
                    <td>{entry.action}</td>
                    <td>{entry.targetId ?? "—"}</td>
                    <td>{entry.id}</td>
                  </tr>
                ))}
                {!data.items.length && (
                  <tr>
                    <td colSpan={5}>감사 기록이 없습니다.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <nav className="pagination" aria-label="감사 페이지">
            <button
              className="btn secondary"
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage(page - 1)}
            >
              이전
            </button>
            <span>
              {page} / {pages} · 총 {data.total}건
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
