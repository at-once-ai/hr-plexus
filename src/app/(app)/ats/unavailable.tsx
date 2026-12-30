import Link from "next/link";

// 권한이 없거나 없는 공고·지원자일 때: 제목과 돌아갈 곳을 함께 보인다.
export function AtsUnavailable({ message }: { message: string }) {
  return (
    <>
      <p className="back">
        <Link href="/ats">← 공고 목록</Link>
      </p>
      <h1>채용</h1>
      <p className="alert">{message}</p>
    </>
  );
}
