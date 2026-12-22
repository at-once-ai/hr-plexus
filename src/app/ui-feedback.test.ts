import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Loading from "./(app)/loading";
import { BusyButton, PasswordField, PendingStatus } from "./ui-feedback";

describe("실제 상태를 표시하는 공통 UI", () => {
  it("비밀번호는 기본 가림·입력 라벨 연결·제출하지 않는 표시 단추를 제공한다", () => {
    const html = renderToStaticMarkup(
      createElement(PasswordField, {
        id: "password",
        label: "비밀번호",
        name: "password",
        required: true,
        autoComplete: "current-password",
        "aria-describedby": "auth-error",
      }),
    );
    expect(html).toContain('type="password"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-controls="password"');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-describedby="auth-error"');
    expect(html).not.toContain("value=");
  });
  it.each([false, true])("처리 상태 %s 에서만 회전표시·잠금·안내를 제공한다", (busy) => {
    const html = renderToStaticMarkup(
      BusyButton({
        busy,
        busyLabel: "확인 중…",
        type: "submit",
        children: "확인",
      }),
    );
    expect(html.includes("busy-spinner")).toBe(busy);
    expect(html.includes('disabled=""')).toBe(busy);
    expect(html).toContain(`aria-busy="${busy}"`);
    expect(html).toContain(busy ? "확인 중…" : "확인");
    const status = renderToStaticMarkup(PendingStatus({ busy, children: "처리 중입니다." }));
    expect(status).toContain('role="status"');
    expect(status.includes("처리 중입니다.")).toBe(busy);
  });
  it("처리 중이 아니어도 업무상 잠금은 유지한다", () => {
    expect(
      renderToStaticMarkup(
        BusyButton({
          busy: false,
          busyLabel: "처리 중",
          disabled: true,
          children: "전송",
        }),
      ),
    ).toContain('disabled=""');
  });
  it("로딩 화면은 개인정보·가짜 진행률 없이 접근 가능한 실제 대기를 안내한다", () => {
    const html = renderToStaticMarkup(createElement(Loading));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("progressbar");
    expect(html).not.toContain("%");
  });
});
