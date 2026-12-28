"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  BASE,
  type External,
  parseExternal,
  type SignerOption,
  UPLOAD_MB,
  UPLOAD_PAGES,
} from "@/modules/econtract/client";
import { useLeaveWarning, useTask } from "../client-task";
import { BLANK_EXTERNAL, type ExternalDraft, ExternalForm } from "./external-form";
import { SignerPicker } from "./signer-picker";
import { sendPdf } from "./upload-send";

// 회사 양식이나 상대방이 보낸 계약서 PDF로 계약을 시작한다(X10).
export function UploadForm({
  renewal,
}: {
  renewal?: {
    id: string;
    title: string;
    signerTitle: string;
    external: External;
  };
} = {}) {
  const router = useRouter();
  const { busy: running, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [title, setTitle] = useState(renewal?.title ?? "");
  const [signerTitle, setSignerTitle] = useState(renewal?.signerTitle ?? "");
  const [expiresOn, setExpiresOn] = useState("");
  const [external, setExternal] = useState<ExternalDraft>(
    renewal ? { ...BLANK_EXTERNAL, ...renewal.external } : BLANK_EXTERNAL,
  );
  const [signer, setSigner] = useState<SignerOption | null>(null);
  const [signerName, setSignerName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  useLeaveWarning(Boolean(title || external.name || file) && !done);
  let problem = "";
  try {
    parseExternal(external);
  } catch (error) {
    problem = `상대방 정보를 확인하세요. ${error instanceof Error ? error.message : ""}`;
  }
  const missing = !file
    ? "PDF 파일을 고르세요."
    : !title.trim()
      ? "계약 이름을 적으세요."
      : problem ||
        (!signer
          ? "회사 서명자를 고르세요."
          : !signer.name && !signerName.trim()
            ? "회사 서명자의 이름을 적으세요."
            : "");
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>PDF 올려서 쓰기</h2>
          <p className="muted">
            회사 양식이나 상대방이 보낸 계약서에 서명 칸을 놓아 서명받습니다. 다음 화면에서 바뀐
            모양을 확인하고 칸을 놓습니다.
          </p>
        </div>
        <a href={`${BASE.business}/new`}>서식으로 쓰기</a>
      </div>
      {renewal && (
        <p className="alert">
          기존 계약의 정보를 불러왔습니다. 새 기간의 PDF와 새 종료일(선택)을 입력해 갱신 초안을
          만드세요.
        </p>
      )}
      <section className="alert" aria-labelledby="upload-notes">
        <h3 id="upload-notes">올리기 전에</h3>
        <ul>
          <li>
            안전을 위해 쪽마다 그림으로 바꿉니다. 완료 PDF에서 글자를 검색하거나 복사할 수 없습니다.
          </li>
          <li>
            <strong>원본은 보관하지 않습니다.</strong> 따로 보관하세요. 어떤 파일이었는지 확인할
            값(해시)만 남깁니다.
          </li>
          <li>
            메모, 인쇄하지 않는 층, 첨부 파일은 들어가지 않습니다. 다음 화면에서 원본과 비교하세요.
          </li>
          <li>
            앱은 금액, 기간, 빠진 조항을 확인하지 않습니다. 올리기 전에 내용을 직접 확인하세요.
          </li>
        </ul>
      </section>
      <section className="panel form" aria-labelledby="upload-file-title">
        <h3 id="upload-file-title">계약서</h3>
        <div className="field">
          <label htmlFor="upload-pdf">계약서 PDF</label>
          <input
            id="upload-pdf"
            type="file"
            accept=".pdf,application/pdf"
            disabled={busy}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          <p className="hint">
            {UPLOAD_MB}MB, {UPLOAD_PAGES}쪽까지. 암호가 걸렸거나 이미 전자서명된 파일은 받지
            않습니다.
          </p>
        </div>
        <div className="field">
          <label htmlFor="upload-title">계약 이름</label>
          <input
            id="upload-title"
            value={title}
            maxLength={60}
            autoComplete="off"
            onChange={(event) => setTitle(event.target.value)}
          />
          <p className="hint">
            상대방이 본인 확인 전에 회사명과 함께 보는 이름입니다. 금액은 적지 마세요.
          </p>
        </div>
        <div className="field">
          <label htmlFor="upload-expires-on">계약 종료일 (선택)</label>
          <input
            id="upload-expires-on"
            type="date"
            value={expiresOn}
            onChange={(event) => setExpiresOn(event.target.value)}
          />
          <p className="hint">
            적어 두면 끝나기 60일 전부터 ‘곧 끝나는 계약’에 표시됩니다. 기간이 정해지지 않은
            계약이면 비워 두세요.
          </p>
        </div>
      </section>
      <ExternalForm personOnly={false} value={external} onChange={setExternal} />
      <div className="contract-people">
        <SignerPicker
          signer={signer}
          name={signerName}
          onSelect={setSigner}
          onName={setSignerName}
        />
        <section className="panel" aria-labelledby="signer-title-head">
          <h3 id="signer-title-head">회사 서명자 직함</h3>
          <div className="field">
            <label htmlFor="signer-title">직함</label>
            <input
              id="signer-title"
              value={signerTitle}
              maxLength={200}
              autoComplete="off"
              onChange={(event) => setSignerTitle(event.target.value)}
            />
            <p className="hint">예: 대표이사. 비워 두고 나중에 적어도 됩니다.</p>
          </div>
        </section>
      </div>
      <section className="panel" aria-labelledby="upload-go">
        <h3 id="upload-go">바꾸고 초안 만들기</h3>
        {missing && <p id="upload-note">{missing}</p>}
        <button
          type="button"
          disabled={busy || Boolean(missing)}
          aria-describedby={missing ? "upload-note" : undefined}
          onClick={() =>
            void run(async () => {
              if (!file) return;
              const { id } = await sendPdf(file, {
                title,
                signerTitle,
                external,
                ...(expiresOn ? { expiresOn } : {}),
                ...(renewal ? { renewalOf: renewal.id } : {}),
                companySignerId: signer?.userId,
                companySignerName: signer?.name ? null : signerName,
              });
              setDone(true);
              router.push(`${BASE.business}/${id}/edit`);
            })
          }
        >
          올리고 다음으로
        </button>
        {notice}
        <p className="hint">쪽수에 따라 몇 초 걸립니다.</p>
      </section>
    </>
  );
}
