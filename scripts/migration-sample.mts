// 데이터 이관 화면 시연용 샘플 파일(가상 데이터)을 만든다. 사용: npm run migration:sample
// .data/이관샘플.xlsx(통과하는 파일)와 .data/이관샘플_오류.xlsx(오류 3건이 있는 파일)
import { mkdirSync, writeFileSync } from "node:fs";
import { isProduction } from "@/config/env";
import { makeFile, sampleData } from "@/test/migration-fixture";

if (isProduction()) {
  console.error("운영 모드에서는 샘플 파일을 만들지 않습니다.");
  process.exit(1);
}
mkdirSync("./.data", { recursive: true });
writeFileSync("./.data/이관샘플.xlsx", await makeFile(sampleData(50)));
const broken = sampleData(50);
broken.employees[0][4] = "이사"; // 코드표에 없는 직급
broken.employees[1][2] = "작년 3월"; // 날짜 형식
broken.employees[2][0] = "E0001"; // 사번 중복
writeFileSync("./.data/이관샘플_오류.xlsx", await makeFile(broken));
console.log("만들었습니다: .data/이관샘플.xlsx, .data/이관샘플_오류.xlsx");
