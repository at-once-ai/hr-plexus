import { loadEnv } from "@/config/env";
import { registerAttendanceEventSubscriber } from "@/modules/attendance";

try {
  loadEnv();
  registerAttendanceEventSubscriber();
} catch (error) {
  // 변수 이름만 담긴 메시지를 남기고 끝낸다(값은 출력하지 않음)
  console.error(`[시작 실패] ${(error as Error).message}`);
  process.exit(1);
}
