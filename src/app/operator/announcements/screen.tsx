"use client";

import { useCallback, useEffect, useState } from "react";

type Announcement = {
  id: string;
  kind: "maintenance" | "incident";
  status: "draft" | "published" | "withdrawn";
  title: string;
  body: string;
  maintenanceStart: string | null;
  maintenanceEnd: string | null;
  version: number;
  createdAt: string;
  publishedAt: string | null;
  withdrawnAt: string | null;
};
type Pending = { id: string; action: "publish" | "withdraw"; version: number };

const KIND = { maintenance: "점검", incident: "장애" };
const STATUS = { draft: "초안", published: "게시 중", withdrawn: "철회" };

function withKstOffset(value: string) {
  return value ? `${value}:00+09:00` : null;
}

export function OperatorAnnouncements() {
  const [items, setItems] = useState<Announcement[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<Announcement["kind"]>("maintenance");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/operator/api/announcements?page=${page}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (response.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      const result = (await response.json()) as {
        items?: Announcement[];
        total: number;
        error?: string;
      };
      if (!response.ok || !result.items)
        throw new Error(result.error ?? "공지를 불러오지 못했습니다.");
      setItems(result.items);
      setTotal(result.total);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "공지를 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => void load(), [load]);

  async function createDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/operator/api/announcements", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          kind,
          title,
          body,
          maintenanceStart: kind === "maintenance" ? withKstOffset(start) : null,
          maintenanceEnd: kind === "maintenance" ? withKstOffset(end) : null,
        }),
      });
      if (response.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "초안을 저장하지 못했습니다.");
      setTitle("");
      setBody("");
      setStart("");
      setEnd("");
      setNotice("초안을 저장했습니다. 게시 전 대상과 본문을 다시 확인하세요.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "초안을 저장하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmTransition() {
    if (!pending) return;
    setBusy(true);
    setError("");
    try {
      const reauth = await fetch("/operator/api/auth/reauthenticate", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, code }),
      });
      if (reauth.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      if (!reauth.ok)
        throw new Error("재인증에 실패했습니다. 비밀번호와 인증 앱 코드를 확인하세요.");
      const response = await fetch(
        `/operator/api/announcements/${encodeURIComponent(pending.id)}/${pending.action}`,
        {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify({ expectedVersion: pending.version }),
        },
      );
      if (response.status === 401) {
        window.location.assign("/operator/login");
        return;
      }
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "공지 상태를 변경하지 못했습니다.");
      setPending(null);
      setNotice(pending.action === "publish" ? "공지를 게시했습니다." : "공지를 철회했습니다.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "공지 상태를 변경하지 못했습니다.");
    } finally {
      setPassword("");
      setCode("");
      setBusy(false);
    }
  }

  return (
    <main className="page wide">
      <header className="page-head">
        <div>
          <p className="eyebrow">HR PLEXUS · OPERATOR</p>
          <h1>점검·장애 공지</h1>
          <p>
            전 고객사 공통 공지입니다. 일반 텍스트만 허용하며 고객별 타기팅·외부 발송은 없습니다.
          </p>
        </div>
      </header>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}

      <section className="panel">
        <h2>새 공지 초안</h2>
        <p>
          개인정보·계정·인증값을 입력하지 마세요. 미리보기는 아래 목록에서 본문 그대로 확인합니다.
        </p>
        <form method="post" className="form" onSubmit={(event) => void createDraft(event)}>
          <label htmlFor="announcement-kind">종류</label>
          <select
            id="announcement-kind"
            value={kind}
            onChange={(event) => setKind(event.target.value as Announcement["kind"])}
          >
            <option value="maintenance">점검</option>
            <option value="incident">장애</option>
          </select>
          <label htmlFor="announcement-title">제목 (최대 100자)</label>
          <input
            id="announcement-title"
            maxLength={100}
            required
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          {kind === "maintenance" && (
            <>
              <p>점검 시각은 한국 표준시(KST, UTC+09:00) 기준으로 입력합니다.</p>
              <label htmlFor="announcement-start">점검 시작 (KST)</label>
              <input
                id="announcement-start"
                type="datetime-local"
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
              <label htmlFor="announcement-end">점검 종료 (KST)</label>
              <input
                id="announcement-end"
                type="datetime-local"
                value={end}
                onChange={(event) => setEnd(event.target.value)}
              />
            </>
          )}
          <label htmlFor="announcement-body">본문 (최대 5,000자, 일반 텍스트)</label>
          <textarea
            id="announcement-body"
            rows={8}
            maxLength={5000}
            required
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
          <button
            className="btn"
            type="submit"
            disabled={busy || (kind === "maintenance" && Boolean(start) !== Boolean(end))}
          >
            초안 저장
          </button>
        </form>
      </section>

      <section className="panel">
        <h2>공지 목록</h2>
        {loading && <p role="status">불러오는 중…</p>}
        {!loading && items.length === 0 && <p>등록된 공지가 없습니다.</p>}
        <div className="stack">
          {items.map((item) => (
            <article className="panel" key={item.id}>
              <div className="page-head">
                <div>
                  <p>
                    {KIND[item.kind]} · {STATUS[item.status]} · 버전 {item.version}
                  </p>
                  <h3>{item.title}</h3>
                  {item.maintenanceStart && item.maintenanceEnd && (
                    <p>
                      점검 시간:{" "}
                      {new Date(item.maintenanceStart).toLocaleString("ko-KR", {
                        timeZone: "Asia/Seoul",
                      })}{" "}
                      ~{" "}
                      {new Date(item.maintenanceEnd).toLocaleString("ko-KR", {
                        timeZone: "Asia/Seoul",
                      })}{" "}
                      (KST)
                    </p>
                  )}
                </div>
                {item.status === "draft" && (
                  <button
                    className="btn"
                    type="button"
                    onClick={() =>
                      setPending({ id: item.id, action: "publish", version: item.version })
                    }
                  >
                    게시 확인
                  </button>
                )}
                {item.status === "published" && (
                  <button
                    className="btn secondary"
                    type="button"
                    onClick={() =>
                      setPending({ id: item.id, action: "withdraw", version: item.version })
                    }
                  >
                    철회 확인
                  </button>
                )}
              </div>
              <p style={{ whiteSpace: "pre-wrap" }}>{item.body}</p>
              <small>
                작성 {new Date(item.createdAt).toLocaleString("ko-KR")} · ID {item.id}
              </small>
            </article>
          ))}
        </div>
        <nav className="pagination" aria-label="공지 페이지">
          <button
            className="btn secondary"
            type="button"
            disabled={loading || page <= 1}
            onClick={() => {
              setPending(null);
              setPage(page - 1);
            }}
          >
            이전
          </button>
          <span>
            {page} / {Math.max(1, Math.ceil(total / 50))}쪽 · 전체 {total}건
          </span>
          <button
            className="btn secondary"
            type="button"
            disabled={loading || page >= Math.ceil(total / 50)}
            onClick={() => {
              setPending(null);
              setPage(page + 1);
            }}
          >
            다음
          </button>
        </nav>
      </section>

      {pending && (
        <section className="panel form" aria-labelledby="announcement-confirm-heading">
          <h2 id="announcement-confirm-heading">
            {pending.action === "publish" ? "게시 전 최종 확인" : "철회 전 최종 확인"}
          </h2>
          {items
            .filter((item) => item.id === pending.id)
            .map((item) => (
              <div key={item.id}>
                <h3>{item.title}</h3>
                <p style={{ whiteSpace: "pre-wrap" }}>{item.body}</p>
                <p>
                  전 고객사 공통 · {KIND[item.kind]} · 예상 버전 {pending.version}
                </p>
              </div>
            ))}
          <label htmlFor="announcement-reauth-password">운영사 비밀번호</label>
          <input
            id="announcement-reauth-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <label htmlFor="announcement-reauth-code">인증 앱 6자리 코드</label>
          <input
            id="announcement-reauth-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
          />
          <div className="button-row">
            <button
              className="btn"
              type="button"
              disabled={busy || !password || !/^\d{6}$/.test(code)}
              onClick={() => void confirmTransition()}
            >
              {busy ? "처리 중…" : "재인증 후 실행"}
            </button>
            <button
              className="btn secondary"
              type="button"
              disabled={busy}
              onClick={() => setPending(null)}
            >
              취소
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
