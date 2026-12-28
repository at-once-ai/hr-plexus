"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DOWNLOAD_DAYS, IDENTITY_TRIES, LINK_MINUTES } from "@/modules/econtract/client";
import { useTask } from "../(app)/client-task";
import { signApi } from "./api";
import { IdentityFields } from "./identity";

type Opened = { company: string; template: string; available: boolean };

// 메일 링크로 들어온 첫 화면. 본인 확인 전에는 회사명과 서식 이름만 보인다(X3).
export function EntryForm({ finished }: { finished: boolean }) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [token, setToken] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const read = () => {
      const found = new URLSearchParams(window.location.hash.slice(1)).get("token");
      // 개발 모드에서 두 번 실행돼도 이미 읽은 값을 빈 값으로 덮지 않는다.
      if (!found) return setToken((now) => now ?? "");
      setToken(found);
      // 주소창과 방문 기록에 링크 값이 남지 않게 한다.
      window.history.replaceState(null, "", window.location.pathname);
      setOpened(null);
      void run(async () => setOpened(await signApi<Opened>("open", { token: found })));
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [run]);
  if (!token)
    return token === null || finished ? null : (
      <p role="status">
        메일이나 카카오톡(문자)으로 받은 링크를 다시 열어 주세요. 이 화면만으로는 계약서를 볼 수
        없습니다.
      </p>
    );
  return (
    <>
      {notice}
      {opened && (
        <section className="panel" aria-labelledby="entry-title">
          <h2 id="entry-title">
            {opened.company}에서 보낸 {opened.template}
          </h2>
          <p>
            본인 확인을 하면 계약서가 열립니다. 회원가입은 하지 않습니다. 링크를 잘못 받았다면 이
            창을 닫아 주세요.
          </p>
          {!opened.available ? (
            <p className="alert warning">
              휴대폰 본인인증이 연결되지 않아 지금은 계약서를 열 수 없습니다.
            </p>
          ) : (
            <form
              method="post"
              className="form"
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void run(async () => {
                  await signApi("verify", {
                    token,
                    notice: data.get("notice") === "on",
                    name: String(data.get("name") ?? ""),
                    phone: String(data.get("phone") ?? ""),
                  });
                  setDone(true);
                  router.push("/sign/contract");
                });
              }}
            >
              <h3>개인정보 안내</h3>
              <ul>
                <li>
                  쓰는 정보: 이름, 이메일, 휴대폰 번호, 계약서에 적은 주소와 내용, 서명, 거절할 때
                  적은 사유, 접속 주소와 브라우저 종류, 열람·서명·내려받은 시각. 법인이면 상호,
                  사업자등록번호, 대표자도 씁니다.
                </li>
                <li>쓰는 목적: 계약 상대방 확인, 계약 체결과 보관, 계약 관련 안내</li>
                <li>
                  받는 곳: 계약을 보낸 {opened.company}. 완료된 계약서는 두 당사자가 각각 받습니다.
                </li>
                <li>보관 기간: 시험 단계라 정하지 않았습니다. 실제로 쓰기 전에 정해 안내합니다.</li>
                <li>확인하지 않으면 이 화면에서 계약서를 볼 수 없습니다.</li>
              </ul>
              <label className="consent">
                <input type="checkbox" name="notice" required />위 안내를 확인했습니다.
              </label>
              <IdentityFields id="entry" />
              <button type="submit" disabled={busy || done}>
                본인 확인하고 계약서 보기
              </button>
              <p className="hint">
                {IDENTITY_TRIES}번 틀리면 링크가 잠깁니다. 확인한 뒤 {LINK_MINUTES}분 동안 볼 수
                있고, 시간이 지나면 메일이나 카카오톡(문자)의 링크를 다시 여세요. 모두 서명한 뒤에는{" "}
                {DOWNLOAD_DAYS}일 동안 완료된 계약서를 받을 수 있습니다.
              </p>
            </form>
          )}
        </section>
      )}
    </>
  );
}
