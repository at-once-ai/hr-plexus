"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  areaOf,
  BASE,
  CONSENT_HR_NOTICE,
  type Content,
  isConsentKind,
  isPerformanceDbKind,
  KINDS,
  type Kind,
  PERFORMANCE_DB_NOTICE,
  parseContent,
} from "@/modules/econtract/client";
import { useLeaveWarning, useTask } from "../../../client-task";
import { contractApi } from "../../api";
import { BodyEditor, toBody, toContent } from "../../body-editor";
import { ContractPaper } from "../../paper";

export function TemplateEditor({
  template,
  saved,
}: {
  saved: boolean;
  template: { id: string | null; kind: Kind; revision: number; name: string; content: Content };
}) {
  const router = useRouter();
  const base = BASE[areaOf(template.kind)];
  const { busy: running, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [name, setName] = useState(
    template.id ? template.name : `우리 회사 ${KINDS[template.kind]}`,
  );
  const [body, setBody] = useState(() => toBody(template.content));
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  useLeaveWarning(dirty);
  const heading = useRef<HTMLHeadingElement>(null);
  // 저장하면 새 판으로 화면을 다시 그리므로 제목에서 시작해 결과를 알린다.
  useEffect(() => {
    if (saved) heading.current?.focus();
  }, [saved]);

  const content = toContent(body);
  let problem = name.trim() ? "" : "서식 이름을 적으세요.";
  try {
    parseContent(template.kind, content);
  } catch (error) {
    problem ||= error instanceof Error ? error.message : "서식 내용을 확인하세요.";
  }
  if (pending) problem ||= "적던 칸을 적용하거나 지우세요.";
  const save = () =>
    run(async () => {
      const { id, revision } = await contractApi<{ id: string; revision: number }>(
        "save-template",
        {
          id: template.id,
          kind: template.kind,
          expectedRevision: template.revision,
          name,
          content,
        },
      );
      setDirty(false);
      setDone(true);
      router.push(`${base}/templates/${id}?saved=${revision}`);
    });
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2 ref={heading} tabIndex={-1} aria-describedby={saved ? "saved-note" : undefined}>
            {template.name}
          </h2>
          {saved && (
            <p id="saved-note" className="alert success">
              저장했습니다. 지금은 {template.revision}판입니다.
            </p>
          )}
          <p className="muted">
            {template.id
              ? `우리 회사 서식 · ${template.revision}판. 저장하면 새 판이 되고, 이미 만든 계약은 바뀌지 않습니다.`
              : "앱이 제공하는 기본 서식입니다. 고쳐서 저장하면 우리 회사 서식이 따로 생깁니다."}
          </p>
        </div>
        <a className="btn secondary" href={`${base}/new?template=${template.id ?? template.kind}`}>
          이 서식으로 계약 쓰기
        </a>
      </div>
      <p className="alert">
        본문의 <code>{"{칸 이름}"}</code>이 계약마다 바뀌는 칸입니다. 앱은 고친 문구가 법에 맞는지
        검토하지 않으므로, 실제로 쓰기 전에 노무사나 변호사의 확인을 받으세요.
      </p>
      {isConsentKind(template.kind) && <p className="alert">{CONSENT_HR_NOTICE}</p>}
      {isPerformanceDbKind(template.kind) && (
        <p className="alert warning">{PERFORMANCE_DB_NOTICE}</p>
      )}
      <div className="contract-split">
        <div className="contract-form">
          <section className="panel">
            <div className="field">
              <label htmlFor="template-name">서식 이름</label>
              <input
                id="template-name"
                value={name}
                maxLength={60}
                autoComplete="off"
                onChange={(event) => {
                  setDirty(true);
                  setName(event.target.value);
                }}
              />
            </div>
          </section>
          <BodyEditor
            kind={template.kind}
            body={body}
            defaults
            onPending={setPending}
            onChange={(next) => {
              setDirty(true);
              setBody(next);
            }}
          />
          <section className="panel">
            {problem && <p id="save-note">저장하려면: {problem}</p>}
            <button
              type="button"
              disabled={busy || Boolean(problem) || !dirty}
              aria-describedby={problem ? "save-note" : undefined}
              onClick={() => void save()}
            >
              {template.id ? "새 판으로 저장" : "우리 회사 서식으로 저장"}
            </button>
            {notice}
          </section>
          {template.id && (
            <details className="workspace-help">
              <summary>이 서식 사용 중지</summary>
              <p>새 계약에 쓸 수 없게 되며 되돌릴 수 없습니다. 이미 만든 계약은 그대로입니다.</p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    await contractApi("stop-template", {
                      id: template.id,
                      expectedRevision: template.revision,
                    });
                    setDirty(false);
                    setDone(true);
                    router.push(`${base}/templates`);
                  });
                }}
              >
                <label className="consent">
                  <input type="checkbox" required />이 서식을 더 이상 쓰지 않습니다.
                </label>
                <button type="submit" className="danger" disabled={busy}>
                  사용 중지
                </button>
              </form>
            </details>
          )}
        </div>
        <section
          className="contract-preview"
          aria-label="서식 미리보기"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 긴 본문을 키보드로 스크롤할 수 있어야 한다.
          tabIndex={0}
        >
          <ContractPaper
            title={name || template.name}
            content={content}
            kind={template.kind}
            values={Object.fromEntries(body.fields.map((f) => [f.name, f.value]))}
          />
        </section>
      </div>
    </>
  );
}
