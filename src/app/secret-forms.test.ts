import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// 화면 준비가 끝나기 전에 누르면 브라우저가 폼을 그대로 보낸다. 기본값(GET)이면 비밀번호나 인증번호가
// 주소와 접속 기록에 남으므로, 이런 칸이 있는 화면의 폼은 POST나 서버 액션이어야 한다.
const SECRET = /<(PasswordField|CodeField|IdentityFields)\b|type="(password|file)"/;

test("비밀번호·인증번호·본인 확인·파일을 받는 폼은 값을 주소로 보내지 않는다", () => {
  const files = readdirSync("src/app", { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => join("src/app", name));
  const open = files.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    if (!SECRET.test(source)) return [];
    return [...source.matchAll(/<form\b[\s\S]*?(?=onSubmit|>)/g)]
      .filter(([tag]) => !/method="post"|action=/.test(tag))
      .map(() => file);
  });
  expect(open).toEqual([]);
});
