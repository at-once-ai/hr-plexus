"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  EXTERNAL_CHANNELS,
  EXTERNAL_TYPES,
  type External,
  externalChannel,
  externalLabel,
  showBizNo,
  showPhone,
} from "@/modules/econtract/client";
import { useTask } from "../../client-task";
import { contractApi } from "../api";

// 외부인의 연락처와 링크 상태. 시험 환경에서만 링크를 직접 열 수 있다(W2).
export function ExternalPanel({
  id,
  external,
  link,
  testable,
}: {
  id: string;
  external: External;
  link: { locked: boolean; issuedAt: string } | null;
  testable: boolean;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [path, setPath] = useState("");
  return (
    <section className="panel" aria-labelledby="external-title">
      <h3 id="external-title">계약 상대방 (외부인)</h3>
      <dl className="workspace-facts">
        <div>
          <dt>{EXTERNAL_TYPES[external.type]}</dt>
          <dd>
            {externalLabel(external)}
            {external.type === "company" &&
              ` · 사업자등록번호 ${showBizNo(external.bizNo)} · 대표자 ${external.representative}`}
          </dd>
        </div>
        <div>
          <dt>서명할 사람</dt>
          <dd>
            {external.name} · {external.email} · {showPhone(external.phone)}
          </dd>
        </div>
        <div>
          <dt>안내 방법</dt>
          <dd>{EXTERNAL_CHANNELS[externalChannel(external)]}</dd>
        </div>
      </dl>
      {link?.locked && (
        <p className="alert danger">
          본인 확인을 5번 틀려 링크가 잠겼습니다. 위 정보가 맞으면 안내 발송의 ‘다시 보내기’로 새
          링크를 보내세요. 틀렸으면 요청을 취소하고 고쳐서 다시 요청하세요.
        </p>
      )}
      {link && !link.locked && <p className="muted">마지막 링크를 만든 때: {link.issuedAt}</p>}
      {testable && (
        <>
          <p className="hint">
            실제 메일이 나가지 않는 시험 환경이라 링크를 여기서 만들 수 있습니다. 새로 만들면 앞
            링크는 쓸 수 없습니다. 운영에서는 이 단추가 나오지 않습니다.
          </p>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setPath("");
                setPath((await contractApi<{ path: string }>("test-link", { id })).path);
                router.refresh();
              })
            }
          >
            시험용 링크 만들기
          </button>
          <p role="status">
            {path && (
              <a href={path} target="_blank" rel="noreferrer">
                시험용 링크 열기 (새 창)
              </a>
            )}
          </p>
          {notice}
        </>
      )}
    </section>
  );
}
