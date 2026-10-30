# HR project 작업 규칙

이 저장소의 기준 문서는 `PRD.md`다. 상단의 "문서 운영 규칙"을 따른다.

- 모든 개발 작업은 `PRD.md`를 기준으로 한다. PRD에 없는 기능, 화면, 데이터 구조, 연동은 만들지 않는다.
- 추가·변경·삭제 요청을 받으면 코드를 고치기 전에 `PRD.md` 수정안을 먼저 제시하고, 사용자 확인을 받아 PRD에 반영·커밋한 뒤 개발한다.
- PRD를 수정할 때는 버전을 올리고 "변경 이력" 표에 날짜와 내용을 남긴다.
- 개발 중 PRD와 다른 구현이 필요하거나 PRD가 모호하면 작업을 멈추고 PRD 수정부터 제안한다.
- 커밋하면 바로 `git push`로 GitHub(비공개)에 올린다(PRD 14.3).
- 새 규칙이 생기거나 개발의 주요 진행이 있으면 README의 "진행 기록" 표 맨 위에 날짜와 한두 줄 요약을 추가하고 같은 커밋에 포함한다.

## 현재 상태 (세션을 시작하면 먼저 확인)

- 마지막 작업일: 2026-10-30
- PRD: v1.9 확정
- 진행 중: 0단계. 0-1~0-4 완료(0-4 재확인: 전체 테스트 94개 통과). 0-5 결정 사항 13개·검증 시나리오 26개를 `docs/phase0-5-plan.md`로 제안함, **사용자 확인 대기 중**
- 다음 할 일:
  1. 0-4 완료 확인과 0-5 결정 사항 확인을 받는다. M3·M4는 사용자 결정 완료(표준은 기준일부터, 과거 이력·퇴사자는 선택 기능 0-5b). M14~M22(과거 이력 이관) 확인 대기.
  2. 확인되면 PRD v1.10으로 14.4-12(데이터 이관) 신설, 14.4-11에 "데이터 이관 완료" 이벤트 추가(M9), 계획 문서 "확정" 표시 후 커밋하고 0-5 개발.
- 개발 메모:
  - 실행: `npm run dev`, 테스트: `npm test`, 타입 검사: `npm run typecheck`, 코드 검사: `npm run check`
  - 개발 DB: `npm run db:migrate`, 샘플 회사: `npm run db:seed` (인원 지정: `npm run db:seed -- 1000`)
  - Core HR 코드는 `src/modules/core-hr/`, 인증·권한·감사로그는 `src/modules/auth/`. 다른 모듈은 `index.ts`로만 가져다 쓴다.
  - DB 작업은 모두 문맥 안에서 한다: 시스템 처리는 `withTenant`, 로그인 사용자는 `withSession`(테스트는 `withUser`). 문맥이 없으면 RLS가 아무것도 보여주지 않는다.
  - RLS 함수·정책은 `src/db/migrations/0003_auth_rls.sql`. 새 테이블에도 `tenant_isolation`, `actor_required` 정책을 넣고, 사원 정보면 `user_scope`도 넣는다.
  - 시험 계정 비밀번호는 `sample1234`(`npm run db:seed`가 계정 목록을 출력).
  - 이벤트는 `src/modules/events/`. Core HR 변경 이벤트는 `core-hr/change-events.ts`가 만든다. 매일 처리: `npm run events:daily`.
  - DB 구조를 바꾸면 `npm run db:generate`로 마이그레이션을 만든다.
  - 이 PC에서 PGlite 새로 만들기가 6~40초로 느리다. 테스트는 `src/test/global-setup.ts`가 만든 저장본(.data/test-template.tar)을 불러와 쓴다(약 0.6초).
  - Biome은 Markdown을 제외한다(표 모양을 바꾸므로).
  - 이 PC의 Bash에서 SQL·따옴표가 많은 heredoc이 깨지는 경우가 있다. 긴 내용은 Write로 파일을 만든다.
  - 사용자에게 보이는 설명은 모두 한국어로 쓴다.
- 작업을 마칠 때 이 "현재 상태"를 갱신한다.
