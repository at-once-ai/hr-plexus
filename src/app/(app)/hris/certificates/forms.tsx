"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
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
      setTargets(await jsonPost("/api/certificates/targets", { query, page }));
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
      {hr && (
        <fieldset>
          <legend>발급 대상 검색</legend>
          <label>
            사번 또는 이름
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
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
            대상 검색
          </button>
          {targets.page > 1 && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => loadTargets(targets.page - 1)}
            >
              이전 대상
            </button>
          )}
          {targets.more && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => loadTargets(targets.page + 1)}
            >
              다음 대상
            </button>
          )}
          <p>현재 권한의 재직·휴직·퇴사자만 검색합니다.</p>
        </fieldset>
      )}
      {hr ? (
        <label>
          발급 대상
          <select value={selected} onChange={(e) => setSelected(e.target.value)} required>
            <option value="">대상을 선택하세요</option>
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
      ) : (
        <p>연결된 본인 사원만 발급할 수 있습니다.</p>
      )}
      {hr && selected && (
        <p>
          <a href={`/hris/certificates?employee=${selected}`}>선택한 사원의 발급 대장 보기</a>
        </p>
      )}
      <label>
        종류
        <select name="kind">
          {Object.entries(CERTIFICATE_KINDS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>선택 출력 항목</legend>
        {Object.entries(PRINT_FIELDS).map(([value, label]) => (
          <label key={value}>
            <input name="fields" value={value} type="checkbox" />
            {label}
          </label>
        ))}
      </fieldset>
      <label>
        용도(선택)
        <input name="purpose" maxLength={100} autoComplete="off" />
      </label>
      <label>
        제출처(선택)
        <input name="recipient" maxLength={100} autoComplete="off" />
      </label>
      {selected !== own && (
        <>
          <label>
            대행 사유
            <textarea name="reason" maxLength={2000} required />
          </label>
          <label>
            <input type="checkbox" name="confirmed" required />
            본인 요청과 전달 대상을 확인했습니다.
          </label>
        </>
      )}
      <p className="hint">
        주민등록번호·연락처·보수·계좌 등 제외 정보는 입력하지 마세요. 인사 원본은 발급 양식에서
        수정하지 않습니다.
      </p>
      {preview && (
        <section className="panel">
          <h3>미리보기 · 정식 증명서 아님</h3>
          <dl>
            {Object.entries(preview.snapshot)
              .filter(([key, value]) => key !== "issuer" && typeof value === "string")
              .map(([key, value]) => (
                <div key={key}>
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
                </div>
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
        {busy ? "처리 중…" : preview ? "확인한 내용으로 발급" : "미리보기"}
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
          setMessage("발급기관 설정을 저장했습니다.");
          router.refresh();
        } catch (error) {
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
        직인 PNG · 256KiB/512px 이하
        <input name="stamp" type="file" accept="image/png" required={!settings.hasStamp} />
      </label>
      <p>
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
        <textarea name="reason" maxLength={2000} required />
      </label>
      <label>
        <input type="checkbox" required />
        해당 발급기관과 직인의 사용 권한을 확인했습니다.
      </label>
      <button type="submit" disabled={busy}>
        설정 저장
      </button>
      {message && (
        <p className="alert" role="status">
          {message}
        </p>
      )}
    </form>
  );
}
