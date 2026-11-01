import { loadShell, ROLE_NAMES } from "./shell";

export const dynamic = "force-dynamic";

// 홈(1-1 D3): 내 역할, 역할별 바로가기, 구독 중인 모듈. 개통 직후 시스템 관리자에게는 시작 순서 안내.
export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ changed?: string }>;
}) {
  const shell = await loadShell();
  const { changed } = await searchParams;
  return (
    <main className="page">
      <h1>안녕하세요</h1>
      {changed && (
        <p className="notice" role="status">
          비밀번호를 바꿨습니다.
        </p>
      )}
      <p>
        <strong>{shell.session.email}</strong>
        <br />
        <span className="muted">
          역할: {shell.roles.map((r) => ROLE_NAMES[r]).join(", ") || "없음"}
        </span>
      </p>

      {shell.fresh && (
        <section className="notice" aria-labelledby="start-title">
          <h2 id="start-title">시작 순서</h2>
          <ol className="steps">
            <li>
              <a href="/migration">데이터 이관</a>: 엑셀 템플릿으로 조직과 사원을 한 번에 올립니다(
              <a href="/migration/guide">이관 가이드</a>).
            </li>
            <li>
              <a href="/settings/accounts">계정·역할</a>: HR 담당자 계정을 만들고 역할을 줍니다.
            </li>
          </ol>
        </section>
      )}

      <h2>구독 중인 모듈</h2>
      {shell.menuModules.length === 0 ? (
        <p className="muted">
          구독 중인 업무 모듈이 없습니다. 기본 기능(인사 기본 정보·로그인)만 쓸 수 있습니다.
        </p>
      ) : (
        <ul className="link-list">
          {shell.menuModules.map((m) => (
            <li key={m.code}>
              <a href={m.href}>{m.label}</a>
            </li>
          ))}
        </ul>
      )}

      {shell.admin && (
        <>
          <h2>관리</h2>
          <ul className="link-list">
            <li>
              <a href="/settings/accounts">계정·역할 관리</a>
            </li>
            <li>
              <a href="/settings/audit">감사 로그</a>
            </li>
            <li>
              <a href="/settings/subscription">구독·크레딧</a>
            </li>
          </ul>
        </>
      )}
    </main>
  );
}
