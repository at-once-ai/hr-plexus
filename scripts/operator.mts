import { loadEnv, operatorKeys } from "@/config/env";
import { createDb } from "@/db/client";
import {
  administerOperator,
  provisionOperator,
  verifyOperatorKeys,
} from "@/modules/operator/commands";

// 비밀값은 해당 명령의 성공 출력에만 한 번 표시한다. 리디렉션/로그 수집 없이 실행한다.
async function main() {
  const [action, target, extra] = process.argv.slice(2);
  if (!action || extra) throw new Error("명령 형식을 확인하세요.");
  if (
    !(["생성", "중지", "복구"].includes(action) && target) &&
    !(["키검증", "키교체"].includes(action) && !target)
  )
    throw new Error("명령 형식을 확인하세요.");
  const { db, client } = createDb(loadEnv().pgliteDataDir);
  try {
    if (action === "생성" && target) {
      const result = await provisionOperator(db, target);
      console.log("운영사 계정 ID:", result.userId);
      console.log("임시 비밀번호(한 번 표시):", result.temporaryPassword);
      console.log("처음 로그인에서 비밀번호 변경과 인증 앱 등록이 필요합니다.");
    } else if ((action === "중지" || action === "복구") && target) {
      const result = await administerOperator(
        db,
        target,
        action === "중지" ? "disable" : "recover",
      );
      if (result.temporaryPassword)
        console.log("임시 비밀번호(한 번 표시):", result.temporaryPassword);
      console.log(
        "기존 세션은 모두 종료했습니다. 복구는 비밀번호 변경/인증 앱 재등록이 필요합니다.",
      );
    } else if ((action === "키검증" || action === "키교체") && !target) {
      const result = await verifyOperatorKeys(db, operatorKeys(), action === "키교체");
      console.log("보호된 인증 정보 확인 건수:", result.checked);
    } else throw new Error("명령 형식을 확인하세요.");
  } finally {
    await client.close();
  }
}

main().catch(() => {
  console.error("운영사 명령을 완료하지 못했습니다. 사용법·설정·대상 계정 상태를 확인하세요.");
  process.exitCode = 1;
});
