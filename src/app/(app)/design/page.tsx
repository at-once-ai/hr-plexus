import { notFound } from "next/navigation";
import { isProduction } from "@/config/env";

export const metadata = { title: "디자인 기준 · HR 플랫폼" };

// 디자인 기준 견본(PRD 14.7 1-1b). 개발 모드에서만 열린다(운영에서는 없는 주소).
const COLORS = [
  ["--action", "주요 단추"],
  ["--point", "왼쪽 메뉴 강조"],
  ["--accent-soft", "선택 바탕"],
  ["--bg", "바탕"],
  ["--surface", "패널"],
  ["--fg", "본문 글자"],
  ["--muted", "보조 글자"],
  ["--line", "선"],
  ["--success", "성공"],
  ["--warning", "주의"],
  ["--danger", "위험"],
] as const;

export default function DesignPage() {
  if (isProduction()) notFound();
  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>디자인 기준</h1>
          <p className="muted">
            모든 화면이 함께 쓰는 색·글자·부품입니다. 테마별 값과 의미색의 대비를 확인합니다.
          </p>
        </div>
        <a className="btn secondary" href="/">
          홈으로
        </a>
      </div>

      <section className="panel" aria-labelledby="colors">
        <h2 id="colors">색</h2>
        <div className="swatches">
          {COLORS.map(([token, label]) => (
            <div key={token} className="swatch">
              <span style={{ background: `var(${token})` }} />
              <strong>{label}</strong>
              <code>{token}</code>
            </div>
          ))}
        </div>
      </section>

      <section className="panel" aria-labelledby="type">
        <h2 id="type">글자</h2>
        <h1>제목 1 (22px)</h1>
        <h2>제목 2 (17px)</h2>
        <h3>제목 3 (14px 굵게)</h3>
        <p>
          본문 14px. 날짜를 고르면 그날의 조직도와 인원을 봅니다. <a href="#type">링크</a>
        </p>
        <p className="muted">보조 글자: 설명과 부가 정보</p>
        <p className="hint">도움말: 입력 칸 아래의 짧은 안내</p>
      </section>

      <section className="panel" aria-labelledby="buttons">
        <h2 id="buttons">단추</h2>
        <div className="inline-row">
          <button type="button">주요 동작</button>
          <button type="button" className="secondary">
            보조 동작
          </button>
          <button type="button" className="danger">
            사용 중지
          </button>
          <button type="button" className="small">
            작은 단추
          </button>
          <button type="button" disabled>
            비활성
          </button>
        </div>
        <p className="hint">
          한 화면에 주요 단추는 하나. 되돌리기 어려운 처리는 위험 단추와 확인 칸.
        </p>
      </section>

      <section className="panel" aria-labelledby="inputs">
        <h2 id="inputs">입력</h2>
        <form className="form">
          <label htmlFor="d-email">이메일</label>
          <input id="d-email" type="email" placeholder="name@example.com" />
          <label htmlFor="d-select">종류</label>
          <select id="d-select" defaultValue="">
            <option value="">전체</option>
            <option>로그인·보안</option>
          </select>
          <fieldset>
            <legend>범위</legend>
            <label className="choice">
              <input type="radio" name="d-scope" defaultChecked /> 전사
            </label>
            <label className="choice">
              <input type="radio" name="d-scope" /> 지정 조직
            </label>
          </fieldset>
          <label className="consent">
            <input type="checkbox" /> <span>확인했습니다</span>
          </label>
        </form>
      </section>

      <section className="panel" aria-labelledby="alerts">
        <h2 id="alerts">알림 상자와 상태 표시</h2>
        <p className="notice">안내: 처리 순서나 참고 사항</p>
        <p className="alert success">성공: 계정을 만들었습니다.</p>
        <p className="alert warning">주의: 같은 사원에게 겹치는 승인대기 발령이 있습니다.</p>
        <p className="alert danger">오류: 마지막 시스템 관리자는 역할을 뺄 수 없습니다.</p>
        <p className="inline-row">
          <span className="badge success">정상</span>
          <span className="badge info">비밀번호 변경 필요</span>
          <span className="badge warning">잠김</span>
          <span className="badge danger">사용 중지</span>
          <span className="badge">구독 안 함</span>
        </p>
      </section>

      <section aria-labelledby="table">
        <h2 id="table">표</h2>
        <div className="table-wrap">
          <table>
            <caption>계정 3개</caption>
            <thead>
              <tr>
                <th scope="col">이메일</th>
                <th scope="col">역할</th>
                <th scope="col" className="num">
                  인원
                </th>
                <th scope="col">상태</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>admin@example.com</td>
                <td>시스템 관리자</td>
                <td className="num">1</td>
                <td>
                  <span className="badge success">정상</span>
                </td>
              </tr>
              <tr>
                <td>hr@example.com</td>
                <td>HR 담당자</td>
                <td className="num">12</td>
                <td>
                  <span className="badge warning">잠김</span>
                </td>
              </tr>
              <tr>
                <td colSpan={4} className="empty">
                  비어 있을 때 안내
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <nav className="pager" aria-label="쪽 넘기기 견본">
          <a href="#table">← 이전 100건</a>
          <a href="#table">다음 100건 →</a>
        </nav>
      </section>
    </main>
  );
}
