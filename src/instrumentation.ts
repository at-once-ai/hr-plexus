// 서버를 시작할 때 환경변수를 검사한다(PRD 14.4-13). 운영에서 필수 값이 없으면 요청을 받기 전에 멈춘다.
// NEXT_RUNTIME은 Next.js가 정하는 런타임 표시(비밀값·설정 아님)로, Node 서버에서만 검사 코드를 불러오는 데 쓴다.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
