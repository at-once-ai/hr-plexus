"use client";

import { useRouter } from "next/navigation";
import { Fragment, useState } from "react";
import {
  CERTIFICATE_KINDS,
  type CertificateSnapshot,
  PRINT_FIELDS,
  STAMP_BYTES,
} from "@/modules/hris/certificates/client";

async function jsonPost(url: string, value: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "처리하지 못했습니다.");
  return data;
}
export function CertificateForm({
  employee,
  people,
  own,
  hr = false,
  more = false,
}: {
  employee: string;
  people: { id: string; name: string; empNo: string }[];
  own: string | null;
  hr?: boolean;
  more?: boolean;
}) {
  const router = useRouter();
  const [preview, setPreview] = useState<{
    expected: string;
    snapshot: CertificateSnapshot;
    pdf: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState("");
  const [selected, setSelected] = useState(employee);
  const [targets, setTargets] = useState({ rows: people, more, page: 1 });
  const [query, setQuery] = useState("");
  const loadTargets = async (page: number) => {
    setBusy(true);
    setError("");
    try {
      const found: typeof targets = await jsonPost("/api/certificates/targets", { query, page });
      setTargets(found);
      // 찾은 목록에 없는 이전 선택이 남아 다른 사람에게 발급되지 않게 한다.
      setSelected((now) =>
        found.rows.some((p) => p.id === now)
          ? now
          : query.trim() && page === 1 && !found.more && found.rows.length === 1
            ? found.rows[0].id
            : "",
      );
      setPreview(null);
      setRequestKey("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "검색하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };
  const read = (form: FormData) => ({
    kind: form.get("kind"),
    fields: form.getAll("fields"),
    purpose: form.get("purpose"),
    recipient: form.get("recipient"),
  });
  return (
    <form
      method="post"
      className="form"
      onChange={() => {
        setPreview(null);
        setRequestKey("");
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setBusy(true);
        setError("");
        try {
          const input = read(form);
          if (!preview) {
            const result = await jsonPost("/api/certificates/preview", {
              employee: selected,
              input,
            });
            setPreview(result);
            setRequestKey(crypto.randomUUID());
          } else {
            const result = await jsonPost("/api/certificates/issue", {
              employee: selected,
              input,
              expected: preview.expected,
              requestKey,
              confirmed: form.get("confirmed") === "on",
              reason: form.get("reason"),
            });
            router.push(`/hris/certificates/${result.id}`);
            router.refresh();
          }
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "처리하지 못했습니다.");
        } finally {
          setBusy(false);
        }
      }}
    >
      {hr ? (
        <fieldset>
          <legend>발급 대상</legend>
          <div className="entry-list">
            <div className="cert-search">
              <label>
                사번 또는 이름으로 찾기
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    // 검색 칸의 Enter가 미리보기로 넘어가지 않게 한다.
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (!busy) loadTargets(1);
                  }}
                  maxLength={100}
                  autoComplete="off"
                />
              </label>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => loadTargets(1)}
              >
                찾기
              </button>
            </div>
            <label>
              사원 선택
              <select value={selected} onChange={(e) => setSelected(e.target.value)} required>
                <option value="">발급할 사원을 선택하세요</option>
                {targets.rows.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.empNo} {p.name}
                  </option>
                ))}
                {selected && !targets.rows.some((p) => p.id === selected) && (
                  <option value={selected}>선택한 사원</option>
                )}
              </select>
            </label>
            <div className="inline-row">
              {targets.page > 1 && (
                <button
                  type="button"
                  className="secondary small"
                  disabled={busy}
                  onClick={() => loadTargets(targets.page - 1)}
                >
                  이전 대상
                </button>
              )}
              {targets.more && (
                <button
                  type="button"
                  className="secondary small"
                  disabled={busy}
                  onClick={() => loadTargets(targets.page + 1)}
                >
                  다음 대상
                </button>
              )}
              {selected && (
                <a href={`/hris/certificates?employee=${selected}`}>이 사원의 발급 대장 보기</a>
              )}
            </div>
            <p className="field-help">담당 범위의 재직·휴직·퇴사자를 찾을 수 있습니다.</p>
          </div>
        </fieldset>
      ) : (
        <p className="muted">내 증명서만 발급할 수 있습니다.</p>
      )}
      <label>
        증명서 종류
        <select name="kind">
          {Object.entries(CERTIFICATE_KINDS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>증명서에 넣을 항목(선택)</legend>
        <div className="options">
          {Object.entries(PRINT_FIELDS).map(([value, label]) => (
            <label key={value}>
              <input name="fields" value={value} type="checkbox" />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        용도(선택)
        <input name="purpose" maxLength={100} autoComplete="off" placeholder="예: 은행 제출용" />
      </label>
      <label>
        제출처(선택)
        <input name="recipient" maxLength={100} autoComplete="off" placeholder="예: OO은행" />
      </label>
      <p className="field-help">
        용도와 제출처에 주민등록번호·연락처·보수·계좌번호를 적지 마세요. 증명서 내용은 인사 정보에서
        가져오며 여기서 고칠 수 없습니다.
      </p>
      {selected !== own && (
        <Fragment key={selected}>
          <label>
            대신 발급하는 사유
            <textarea name="reason" maxLength={2000} rows={3} required />
          </label>
          <label>
            <input type="checkbox" name="confirmed" required />
            본인 요청과 전달 대상을 확인했습니다.
          </label>
        </Fragment>
      )}
      {preview && (
        <section className="panel" aria-label="증명서 미리보기">
          <h3>미리보기 · 정식 증명서 아님</h3>
          <dl className="facts">
            {Object.entries(preview.snapshot)
              .filter(([key, value]) => key !== "issuer" && typeof value === "string")
              .map(([key, value]) => (
                <Fragment key={key}>
                  <dt>
                    {{
                      name: "성명",
                      from: "시작일",
                      to: "종료일",
                      org: "소속",
                      position: "직위",
                      job: "직무",
                      purpose: "용도",
                      recipient: "제출처",
                      issuedOn: "발급일",
                      kind: "종류",
                    }[key] ?? key}
                  </dt>
                  <dd>
                    {key === "kind" ? CERTIFICATE_KINDS[preview.snapshot.kind] : String(value)}
                  </dd>
                </Fragment>
              ))}
          </dl>
          <p>
            발급기관: {preview.snapshot.issuer.name} · 대표자{" "}
            {preview.snapshot.issuer.representative}
          </p>
          <p>아래 발급 버튼을 누르면 이 내용과 직인으로 정식 발급됩니다.</p>
          <button
            className="secondary"
            type="button"
            onClick={() => {
              const bytes = Uint8Array.from(atob(preview.pdf), (c) => c.charCodeAt(0));
              const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
              const a = document.createElement("a");
              a.href = url;
              a.download = "certificate-preview.pdf";
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            미리보기 PDF 받기
          </button>
        </section>
      )}
      <button type="submit" disabled={busy || !selected}>
        {busy ? "처리 중…" : preview ? "확인한 내용으로 발급" : "내용 미리보기"}
      </button>
      {error && (
        <p className="alert danger" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function IssuerForm({
  settings,
}: {
  settings: {
    version: number;
    name: string;
    representative: string;
    address: string;
    enabled: boolean;
    hasStamp: boolean;
  };
}) {
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <form
      method="post"
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setBusy(true);
        setMessage("");
        try {
          const file = form.get("stamp");
          if (file instanceof File && file.size > STAMP_BYTES)
            throw new Error("직인은 256KiB 이하여야 합니다.");
          const r = await fetch("/api/certificates/issuer", {
            method: "POST",
            body: form,
            cache: "no-store",
          });
          const data = await r.json();
          if (!r.ok) throw new Error(data.error);
          setFailed(false);
          setMessage("발급기관 설정을 저장했습니다.");
          router.refresh();
        } catch (error) {
          setFailed(true);
          setMessage(error instanceof Error ? error.message : "처리하지 못했습니다.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <input type="hidden" name="version" value={settings.version} />
      <label>
        발급기관명
        <input name="name" maxLength={100} required defaultValue={settings.name} />
      </label>
      <label>
        대표자명
        <input
          name="representative"
          maxLength={100}
          required
          defaultValue={settings.representative}
        />
      </label>
      <label>
        회사 주소(선택)
        <input name="address" maxLength={200} defaultValue={settings.address} />
      </label>
      <label>
        직인 이미지
        <input name="stamp" type="file" accept="image/png" required={!settings.hasStamp} />
      </label>
      <p className="field-help">
        PNG 파일, 256KiB·가로세로 512px 이하.{" "}
        {settings.hasStamp
          ? "직인이 등록되어 있습니다. 새 파일을 고르지 않으면 기존 직인을 유지합니다."
          : "직인을 먼저 등록하세요."}
      </p>
      <label>
        <input name="enabled" type="checkbox" defaultChecked={settings.enabled} />
        정식 발급 사용
      </label>
      <label>
        설정 변경 사유
        <textarea name="reason" maxLength={2000} rows={3} required />
      </label>
      <label>
        <input type="checkbox" required />
        해당 발급기관과 직인의 사용 권한을 확인했습니다.
      </label>
      <button type="submit" disabled={busy}>
        {busy ? "저장 중…" : "설정 저장"}
      </button>
      {message && (
        <p className={failed ? "alert danger" : "alert success"} role={failed ? "alert" : "status"}>
          {message}
        </p>
      )}
    </form>
  );
}
