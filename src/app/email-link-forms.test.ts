import { afterEach, expect, test, vi } from "vitest";
import { ActivateAccountForm } from "./email-link-forms";

const mocks = vi.hoisted(() => ({ setToken: vi.fn() }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: () => ["", mocks.setToken],
  useEffect: (effect: () => void) => {
    effect();
    effect();
  },
}));
vi.mock("./actions", () => ({
  finishEmailLinkAction: vi.fn(),
  requestPasswordResetAction: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
test("주소에서 지운 초대 토큰은 효과 재실행 때 빈 값으로 덮지 않는다", () => {
  const location = { hash: "#token=synthetic-link", pathname: "/account/activate" };
  const replaceState = vi.fn(() => {
    location.hash = "";
  });
  vi.stubGlobal("window", { location, history: { replaceState } });
  ActivateAccountForm();
  expect(mocks.setToken).toHaveBeenCalledExactlyOnceWith("synthetic-link");
  expect(replaceState).toHaveBeenCalledOnce();
});
