# HR project 작업 규칙

이 저장소의 기준 문서는 `PRD.md`다. 상단의 "문서 운영 규칙"을 따른다.

- 모든 개발 작업은 `PRD.md`를 기준으로 한다. PRD에 없는 기능, 화면, 데이터 구조, 연동은 만들지 않는다.
- 추가·변경·삭제 요청을 받으면 코드를 고치기 전에 `PRD.md` 수정안을 먼저 제시하고, 사용자 확인을 받아 PRD에 반영·커밋한 뒤 개발한다.
- PRD를 수정할 때는 버전을 올리고 "변경 이력" 표에 날짜와 내용을 남긴다.
- 개발 중 PRD와 다른 구현이 필요하거나 PRD가 모호하면 작업을 멈추고 PRD 수정부터 제안한다.
- **보안 기준(PRD 14.4-13)은 모든 작업에서 항상 지킨다:** 서버에서 입력 검증·길이 상한, 비밀번호는 bcrypt(비용 12, 72바이트 상한) 해시만, 비밀값·DB 접속 정보는 환경변수로만(`src/config/env.ts`에서만 읽음, 코드·문서에 값 금지), `.env*`는 깃 제외(`.env.example`만 올림), 세부 작업 시작마다 `npm run deps:check`(높음·심각 취약점은 다음 작업 전에 해결), 운영 HTTPS, 매개변수 SQL만(`sql.raw` 금지), HTML 직접 넣기·`eval` 금지, 상태 변경 요청 출처 확인, 업로드는 읽기 전 크기 확인, 응답에 내부 오류 내용 금지. 지킬 수 없으면 멈추고 PRD 수정부터 제안한다.
- 커밋하면 바로 `git push`로 GitHub(비공개)에 올린다(PRD 14.3).
- **알림:** 전체 규칙(`~/.claude/CLAUDE.md`의 "알림")을 따른다.
- 새 규칙이 생기거나 개발의 주요 진행이 있으면 README의 "진행 기록" 표 맨 위에 날짜와 한두 줄 요약을 추가하고 같은 커밋에 포함한다.
- 세부 작업 마무리 순서: deps/check/typecheck/contrast 사전 검사 → 독립 보안·PRD 검토 및 지적 보완·재검토 → 변경분 고정 후 전체 회귀/실제PG/빌드/브라우저 최종시험 → 기록·커밋·푸시. 독립 검토 전에 돌린 전체 시험은 최종 코드 통과로 기록하지 않으며, 검토 후 코드가 바뀌면 최종 시험을 다시 실행한다(`.claude/skills/finish-task/SKILL.md`, PRD14.5).

## 현재 상태 (세션을 시작하면 먼저 확인)

- 마지막 작업일: 2026-12-11
- PRD: v1.30.7 확정
- **1-7 D11-5 문의·화면 개발·검증 완료, 사용자 확인 대기(2026-12-11):** `feat/phase1-7-helpdesk-ui`, 계획 선커밋 `8d94e3f` 후 미커밋 구현을 재개. 문의/RLS/암호화·30일 합성 만료·세션재검증·HR Ops 화면 연결. 독립 권장2건(중복JSON키/화면요청경쟁) 보완·재검토0/0 뒤 전체51파일573건·실제PG75종·빌드 통과(09:18~09:31 약13분). 브라우저 기능14건·분리 최종화면5건 통과, 통합 화면 대기 시간초과는 보존·원인 미단정. 실제모델/운영 미실시·1-7 전체완료 아님. 상세 `docs/phase1-7-ui-verification.md`.
- **재개 검증 완료(2026-12-10):** 사용자 승인 후 ExcelJS 고정 패치 계획 문서 선커밋 `694926d` 푸시. 버전/원본 해시 검증 postinstall·새 격리 npm ci·반복/손상 검증 완료. 독립 권장3건 보완·재검토0/0 후 전체/PG/빌드 통과. 과거 인계 `docs/handoff-2026-12-09.md`와 첫 실패 로그 보존, 기존 확인용DB/키·3100/3101 미변경.
- **1-7 D11-4 검색·근거·mock 서버 기반 개발·검증 완료**(2026-12-10): `feat/phase1-7-answer-engine` 원격 연결 있음. 검색/근거·추출식mock/예약·선점·재검증·사용 확정, 정리 실패는 확정 보류0 대신 상태/차감미확정. 최초540/541 실패 후 승인된ExcelJS 조기end 패치 적용·집중134건, 독립 재검토 뒤 고정 코드 전체47파일553건·실제PG67종·운영 빌드 통과(09:42~10:04 약22분). 신규UI/HTTP 없음·브라우저 미실시, 문의/인계·실제 모델 평가 후속, 1-7 전체완료 아님. `.data/test-1-7-answer-final-r2.log`·`-r2-summary.json`, 상세 `docs/phase1-7-answer-verification.md`.
- **1-7 D11-3 크레딧·예약 기반 개발·검증 완료**(2026-12-09): 월1000/상한·수기 승인·요청HMAC/멱등·단일 선점/불명/만료·원장 원자 확정·공유 시험 제한·80/100% 알림. 독립 지적3건 보완·재검토 추가 결함0 후 전체44개 파일422건·실제PG61종·빌드 통과. 검색/모델/mock 호출기·문의/UI 미구현, 실제 호출/고객 데이터 없음. `docs/phase1-7-credits-verification.md`. CI는 PR 전 미실행.
- **1-7 D11-2 규정 기반 개발·검증 완료**(2026-12-09): `plan/phase1-7-helpdesk`, 기반 main `5e22256`. 승인 PRD 선커밋 `5ed32cc` 후 암호화 버전·전사HR 관리/현재게시 열람·RLS/복합참조·감사/DB revision·키 교체/복구 구현. 독립 지적4건 보완·재검토 차단0 후 전체43개 파일407건·실제PG53종·빌드 통과. 크레딧/검색/인계/화면 미구현, 1-7 전체완료 아님. 실제 LLM 호출/고객 데이터/운영은 별도 승인 전 금지. 상세 `docs/phase1-7-foundation-verification.md`.
- **1-5·1-5b·1-6 후속 보완 PR #14 사용자 병합 완료**(2026-12-09, `5e22256`): 독립 재검토0/0·전체41개 파일394개·PG45종·빌드·브라우저24/실서비스4/최종화면15건 통과. 코드 CI `48216243823`, 최종 문서 `961fb6b` CI `48217904958` 및 병합 main CI `48220640139` 성공 확인. 상세 `docs/phase1-5-followup-verification.md`.
- **의존성 보안 보완·PR #13 사용자 병합 완료**: 병합 `d5af2c3`·main CI `48206635999` 성공(2026-12-09 확인). ExcelJS 하위 unzipper0.12.5 override로 높음2건 해소, 높음/심각0·보통5(기존 예외 하위집합). 당시 최종 전체36개 파일375개·격리PG45종·운영 빌드 통과. `docs/phase-dependency-security-plan.md`.
- 진행 중: **0단계 완료.** 1단계 계획 확정(PRD 14.7). 1-1·1-1b·1-2 완료(사용자 확인 2026-11-01). **1-2b 완료**(사용자 PDF 확인 2026-11-13, 입력 검증·범위 밖 인원 비공개 보완, 과거 이력 이관 시험 시간 초과 보완, 전체 시험 27개 파일 278개·check·typecheck 통과).
- **Astra 기반 보완 H1~H6 개발·검증 완료, 사용자 확인 대기**(2026-11-24, PRD 14.8). 로컬·GitHub CI 전체28개 파일299개·실제 PostgreSQL18 동시성11종·브라우저9건·빌드·check·typecheck·contrast 통과, 취약점0. 독립 재검토 지적 보완 후 승인 가능 판단. 코드 커밋 `fd5c8b5`, CI `45241840958` 성공. 이후 검증 기록 커밋은 문서만이므로 CI 미실행. 상세 `docs/phase1-hardening-plan.md`.
- **1-3 개발·검증·PR#4 병합 완료**(2026-11-24, 병합 `799f7cb`): 사용자 D1~D10 승인·PRD 선커밋 후 구현. PRD v1.27.1, 전체29개 파일319개·PostgreSQL16종·브라우저9건+최종모바일2건·키 교체 명령·백업 복구·build/check/typecheck 통과, 취약점0. 최종 문서 커밋의 CI `45318518856`도 성공. 독립 지적2건 수정·재현시험 통과, 수정 후 독립 재검토는 도구 오류로 미실행. 상세 `docs/phase1-3-plan.md`. 병합과 별도로 실제 개인정보 수집/출시는 미승인.
- **1-4 개발·검증·PR#5 병합 완료**(병합 `263ea9f`, 2026-12-05 GitHub 확인). 해당 main CI `46355315918` 성공. 2026-11-24 기록의 전체31개 파일333개·PG25종·브라우저12건·PDF/키교체/복구 통과는 이번에 재실행한 결과가 아니다. 상세 `docs/phase1-4-plan.md`. 사용자 화면 확인 완료 여부는 미확인이고 실제 수집/직인·법무/운영 승인은 별도.
- **1-5 구현·PR #9 병합**(2026-12-05, merge `a1564b9`): 당시 전체33개 파일364개·PG45종·CI 통과. 당시 미완료였던 독립 검토/브라우저는 2026-12-09 후속 보완에서 수행해 발견 결함 수정·재검토·최종394개/PG45종/빌드 통과. 보완 PR·CI/사용자 검토는 별도, 실제 운영 Host/proxy/계정 확인은 여전히 미실시. 상세 `docs/phase1-5-plan.md`, `docs/phase1-5-followup-verification.md`.
- **1-5b UX 디자인 적용, 사용자 화면 확인 대기**: 2026-12-05 사용자 승인 블루/중성 시안 적용·당시364개/대비/빌드 통과. 2026-12-09 실제1440/390px·양테마·키보드·조직도 인쇄 확인 수행. 디자인 토큰 추가 변경 없음. 상세 `docs/phase1-5b-ux-plan.md`, 후속 검증서.
- **1-6 메일 연동 구현·자동 검증 완료, 사용자 확인 대기**(2026-12-05): SES 서울 리전, 비운영 mock 전용, 24시간 1회용 초대·재설정 링크 및 운영사 첫 관리자 이메일 재전송. 비운영 SES 차단·교차 목적 토큰 폐기를 독립 검토로 보완. 전체 35개 파일·372개 시험, PostgreSQL 격리·동시성 45종, `check`/`typecheck`/`build` CI 통과(`#11`, 실행 `47524109378`). 로컬 `POSTGRES_TEST_URL`은 미설정, 실제 SES 발송은 별도 승인 전 금지. 공개 재설정 IP/전역 제한·시간 기반 계정 열거 완화는 후속 기반 작업. 상세 `docs/phase1-6-plan.md`.
- 다음 할 일:
   0. **다음은 D11-5 사용자 화면 확인·PR/CI 및 D11-6 검증 공백 정리**: D11-5는 독립 재검토 후 전체573건/실제PG75종/빌드·기능14/분리화면5건 통과. 코드push만으로main전용CI가 실행되지 않으므로 PR/수동CI·병합은 별도로 확인한다. 최소100개 합성 문항 고정 및 실제모델 평가 준비·실제 공급자 비용/토큰 한도·유료/API·고객데이터/법무/보관/국외이전 승인은 별도다.
  1. 1-5b/1-6 실제 브라우저 확인은 2026-12-09 수행, 사용자 직접 화면 확인은 별도 대기. 실제 SES 발송은 서비스 테스트/오픈 전 별도 승인.
  2. 1-5 독립 검토·390px/양테마/키보드는 후속 보완에서 수행. 기존P1~P20의 모든 시험 공백을 해결했다고 주장하지 않으며 후속 계획서에 범위를 분리. 운영 Host/proxy·실제 운영자/복구 계정·키 백업/복구 책임·보관 정책은 출시 전에 별도 확인.
  3. 기반 보완·1-3의 실제 수집/출시 전 외부 계약·수집 근거·법무·보관/파기·운영 키 책임 확정은 별도다. 운영 앱 DB는 아직 PGlite이며 실제 PostgreSQL 운영 전환은1-10이다.
  4. 보완 브랜치 `deps:check`: 보통5건(ExcelJS/glob 전이 예외 PRD14.6), 높음/심각0. main의 PR #12는 Biome2.6.10·PGlite0.6.1·Next16.5.0·Sharp0.35.6 반영 상태. 추가 업데이트 후보 SES SDK3.1187.0·PGlite0.6.3·Next16.5.1은 이번 취약점 복구와 분리.
- 시험 메모(2026-11-13): 전체 시험은 이 PC에서 개발 서버·브라우저를 켠 채 돌리면 메모리 부족으로 60초 시간 초과가 연쇄로 난다. 서버·브라우저를 끄고 `--maxWorkers=2`로 돌리면 약 11분(`.data/test-*.log`). 엑셀 저장은 `migration/workbook-output.ts`의 `writeWorkbook`을 쓴다.
- 운영 도구(2026-11-01, Claude Code 다시 시작 뒤부터 사용): 세션 시작은 `/start-session`, 세부 작업 마무리는 `/finish-task`(검사 → `security-prd-reviewer` 독립 검토 → 기록 4곳 → 커밋). 커밋 전 훅(`.githooks/pre-commit`)이 check·typecheck를 돌림. GitHub 자동 시험 `.github/workflows/ci.yml`. 조사는 `external-decision-researcher`(외부 결정 비교표), `ux-reference-researcher`(1-5b). 화면 확인은 Playwright MCP(창 크기 조절·PDF 저장 가능). 이 프로젝트에서는 claude.ai 연결 도구(Google·Notion 등)와 동기화 플러그인을 꺼 둠(`.claude/settings.local.json`, 이 PC 전용). GitHub는 MCP 대신 이미 로그인된 `gh` 명령으로 자동 시험 결과·이슈를 본다(`gh run list --workflow ci.yml`).
- 개발 메모:
  - 2026-12-11 D11-5: 최종 로그 `.data/test-1-7-ui-final-20261211.log`·`-summary.json`(전체573건/PG75종/build), 기능 `.data/helpdesk-ui-results-20261210-r4.json` 14건 뒤 통합화면 시간초과, 분리 최종화면 `.data/helpdesk-ui-final-screen-20261211.json` 5건/40상태. 실패를 성공으로 덮어쓰지 않음. 확인 앱3100은 새 합성DB `.data/pglite-helpdesk-ui-20261210-r4`, 실행기 `.data/helpdesk-ui-server-20261210.cjs -r4`. 환경/계정 `.data/helpdesk-ui-env-20261210-r4.json`·`-fixture-20261210-r4.json`은 출력/Git금지. 주소 `http://localhost:3100/helpdesk`, 전사HR `hr@c1-9b7bd5a6.test`·일반 `a1@c1-9b7bd5a6.test`·관리자 `admin@c1-9b7bd5a6.test`, 비밀번호 fixture PASSWORD. 실제API/메일0·기존확인DB/키 미변경. 서버 기동은 로컬합성설정을 프로세스에만 로드하며 만료/키 명령은 별도 대상 명시 필수.
  - 2026-12-10 ExcelJS: `scripts/patch-exceljs.mjs` postinstall이4.4.0/실제unzipper0.12.5 및 원본/정확한 결과 해시를 검사, 조기end만 무시. 설치 시 임의 편집본이면 실패하므로 수동 수정/하향 금지. 정상 메모리/파일 각30회·중간/후반 절단·오류/종료와 기존Zip Slip2종 유지. 새 격리 설치 `.data/exceljs-clean-install-PyJdxk` 성공. 최종 실행기는r2파일이 있으면 덮어쓰기를 거부하므로 다음 실행은 새 경로를 사용한다. 이번 전체 약21분·PG/빌드 포함약22분, 이후 예상시간은25~30분으로 안내한다.
  - 1-7 크레딧: `helpdesk/credits.ts`, `credit-schema.ts`,0032 migration. 요청HMAC 키 별도 환경변수, 공유 일일 시험 요청 예산 기본0(서버 system의 setTestBudget만 설정, 유료 승인이 아님). 사용/정정은 `subscription/credit-lock.ts` 공통 잠금 순서. 일반 사용자의 집계/알림 쓰기는 DB에서 거부. 최종 로그 `.data/test-1-7-credits-final.log`, 단계별 종료코드 `.data/test-1-7-credits-final-summary.json`, 실행기 `.data/verify-1-7-credits-final.cjs`(모두 Git 제외). 전체422건 약14분·PG/빌드 포함약16분, Node 직접 UTF-8 로그로 혼합 인코딩 개선. 기존 확인용DB에0032 미적용·앱/프록시 미기동. 새UI/API 없음, 화면 확인은 후속.
  - 1-7 기반: `src/modules/helpdesk/` 서버 공개창구. 별도 HELPDESK 키를 env.ts에서만 읽음. `helpdesk:keys rotate/verify <고객사ID>`는 명시적 PGLITE_DATA_DIR 필수, 앱 종료·백업 후 사용. 기존 확인용DB에0031 미적용. 최종 로그 `.data/test-1-7-foundation-final.log`, 407건 약26분. PowerShell 로그 혼합인코딩 보완 필요, 다음 실행 예상시간은25~30분으로 안내. 신규 UI/HTTP 없음, 브라우저는 후속. 앱3100/프록시3101은 이번 전체시험 전에 종료했으며 재기동하지 않음.
  - 2026-12-09 후속 화면 시험: 새 합성DB `.data/pglite-ux-email-20261209-r2`(기존DB와 분리), 설정 `.data/ux-email-env-20261209.json`·계정/토큰 `.data/ux-email-fixture-20261209.json`·브라우저 상태 `.data/ux-email-browser-state-20261209.json`은 출력/Git 금지. 앱3100/프록시3101은 최종 전체시험 전 종료했고, 최종 검증 뒤 사용자 확인용으로 재기동(현재 로그인200). 주소 `http://localhost:3101/login`, 합성 관리자 `admin@c1-9ca5b198.test`, 비밀번호 fixture PASSWORD. 스크립트 `.data/ux-email-browser-20261209.cjs`, `.data/operator-mutations-browser-20261209.cjs`, `.data/operator-final-smoke-20261209.cjs`. 재기동 시 합성 설정을 프로세스 환경에만 로드하고 localhost3101 사용. 메일mock만, 초대/재설정 시험 토큰은 이미 소비됨.
  - 운영사 인증 서버 기반: `src/modules/operator/auth/`, HTTP/UI `src/app/operator/`, 명령 `npm run operator -- 생성/중지/복구/키검증/키교체`. 사용법/별도 키/남은 운영 조건 `docs/operator-auth-operations.md`. 명령 전용 `operator/commands.ts`를 웹에서 가져오지 않는다. 실제 운영 Host/proxy 설정·운영자 계정·화면 승인은 별도이며 생성/운영 사용 금지.
  - 2026-12-05: 의존성 설치 잠금을 풀기 위해 이번 세션에서 시작한 확인용 앱3100을 종료했다. 아래 과거 “실행 중” 표기는 당시 기록이며 현재 기동 상태를 뜻하지 않는다. 기존 확인용 DB는 재생성/seed/새 버전 열기 없이 유지했다. 재시작 전 PGlite0.6.0의 기존DB 호환성을 별도 복제본으로 확인할 것.
  - 증명서: `src/modules/hris/certificates/`(서버index.ts/화면client.ts), `/hris/certificates`·`/certificate-verify`. 승인 설계 `docs/phase1-4-plan.md`, 운영/신뢰프록시/공유제한 `docs/certificate-operations.md`. 카드와 문서/직인 모두 기존 `record:keys rotate/verify` 대상. 별도합성DB `.data/pglite-certificates-ui-20261124-r3`; 계정 `.data/certificate-ui.json`, 합성키/프록시 `.data/certificate-ui-env.json`(출력/Git금지). 확인용 앱3100·로컬합성프록시3101 실행 중. 전사HR `hr@c1-b0ff41dc.test`, 본인 `a1@c1-b0ff41dc.test`, 관리자 `admin@c1-b0ff41dc.test`(fixture PASSWORD). 공개 확인은3101/certificate-verify 사용. 브라우저/PDF 결과 `.data/certificate-*`, 전체시험 `.data/test-1-4-final-r2.log`.
  - 인사기록카드: `src/modules/hris/`(브라우저 공개창구 `client.ts`, 서버 `index.ts`), `/hris`·`/settings/record-cards`. 키 설정은 env.ts의 `recordKeys`만 사용. `npm run record:keys -- rotate/verify <고객사-ID>`, 운영 절차 `docs/record-card-keys.md`. 실제 키/개인정보는 사용하지 않았다. 확인용 별도 합성 DB `.data/pglite-records-ui-20261124-r2`, 시험 키는 `.data/record-ui-env.json`(출력·Git 추가 금지). 서버는3100번에서 실행 중. 합성계정 전사HR `hr@c1-b9211cdb.test`, 관리자 `admin@c1-b9211cdb.test`, 본인 `a1@c1-b9211cdb.test`(비밀번호는 fixture PASSWORD). 브라우저 시험 `.data/record-ui.cjs`, 결과 `.data/record-ui-results.json`, 최종모바일/no-store확인 `.data/record-ui-smoke.cjs`, 전체시험 `.data/test-1-3-final-serial.log`.
  - 실행: `npm run dev`, 테스트: `npm test`, 타입 검사: `npm run typecheck`, 코드 검사: `npm run check`
  - 개발 DB: `npm run db:migrate`, 샘플 회사: `npm run db:seed` (인원 지정: `npm run db:seed -- 1000`)
  - Core HR 코드는 `src/modules/core-hr/`, 인증·권한·감사로그는 `src/modules/auth/`. 다른 모듈은 `index.ts`로만 가져다 쓴다.
  - DB 작업은 모두 문맥 안에서 한다: 시스템 처리는 `withTenant`, 로그인 사용자는 `withSession`(테스트는 `withUser`). 문맥이 없으면 RLS가 아무것도 보여주지 않는다.
  - RLS 함수·정책은 `src/db/migrations/0003_auth_rls.sql`. 새 테이블에도 `tenant_isolation`, `actor_required` 정책을 넣고, 사원 정보면 `user_scope`도 넣는다.
  - 시험 계정 비밀번호는 `sample1234`(`npm run db:seed`가 계정 목록을 출력).
  - 1-2b 확인용 기존 DB `.data/pglite-1-1`의 전사 HR 시험 계정: `hr@f154ec75.example.com`(샘플 계정). 다른 DB에서는 이메일이 다를 수 있다. 기존 DB 확인을 위해 seed를 다시 실행하지 않는다.
  - 자동 번호: `core-hr/org-codes.ts`(조직 ORG0001~, 코드표 UNT·GRD·POS·DTY·JOB·EMP001~, 사번 입사연도+순번 20260001), 이관의 빈칸 채우기 `migration/auto-numbers.ts`. 조직 코드 정정은 `correctOrgCode`. 이관 결과 확인 화면 `/migration/result`(`migration/result.ts`).
  - 데이터 이관은 `src/modules/migration/`, 화면 `/migration`(시스템 관리자). 과거 이력 이관은 같은 모듈 `history*.ts`와 Core HR `history.ts`, 화면 `/migration/history`(전사 HR), 가이드 원본 `docs/migration-guide.md`(화면 `/migration/guide`). 가이드 오류 표는 테스트가 실제 오류 분류와 맞춰 봄. 대량 시연: `npm run migration:demo -- standard 1000` → 화면에서 표준 이관 → `-- history <고객사 ID>` → 화면에서 과거 이력, 결과 확인 `-- check <고객사 ID> <날짜...>`. 개발 서버가 켜져 있으면 `PGLITE_DATA_DIR=./.data/pglite-demo`로 따로 띄운다(한 DB를 두 프로그램이 같이 열면 안 됨). 시연 파일은 모두 `.data/시연파일/`에 01~07 번호로 만들고 용도는 `읽어보기.txt`(01·05는 화면 템플릿과 같은 빈 양식, 나머지는 채운 예시·오류 예시). `npm run migration:sample`은 50명짜리 01~04. 고객이 실제로 쓰는 파일은 화면에서 내려받는 템플릿뿐.
  - 환경변수: `src/config/env.ts`에서만 읽음, 목록은 `.env.example`(개발 PC 값은 `.env.local`). 운영 모드 시작에는 `PGLITE_DATA_DIR` 필수. 라이브러리 점검 `npm run deps:check`.
  - 기반 보완 검증: `npm run verify:hardening`. 실제 PostgreSQL은 `npm run test:postgres`(시험 전용 `POSTGRES_TEST_URL`, DB 이름 `hr_plexus_test`). Windows 로컬 PostgreSQL 18은 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/postgres-local.ps1`로 별도 임시 클러스터 검증·종료. 운영 앱 연결은 아직 PGlite다.
  - 기반 보완 확인용 DB는 `.data/pglite-hardening-ui-20261123`(합성 데이터, 기존 사용자 확인용 DB와 별개). 운영 빌드 후 `PGLITE_DATA_DIR=./.data/pglite-hardening-ui-20261123 npm start -- -p 3100`, 주소 `http://localhost:3100`. 샘플 계정은 관리자 `admin@c1-1c65a0c4.test`, 전사 HR `hr@c1-1c65a0c4.test`, 범위 HR `hr-sales@c1-1c65a0c4.test`, 비밀번호는 `src/test/auth-fixture.ts`의 `PASSWORD`(이 DB는 db:seed 비밀번호와 다름). `.data/hardening-ui.cjs`에 브라우저 시험, 결과는 `.data/hardening-ui-results.json`.
  - 보안: 길이 상한 `src/lib/input.ts`, 공통 헤더·HTTPS·출처 확인 `src/proxy.ts`, 금지 코드 검사 `scripts/security-check.mts`(`npm run check`에 포함). 운영 모드 확인: `npm run build` 후 `PGLITE_DATA_DIR=./.data/pglite npm start`.
  - 구독·AI 크레딧은 `src/modules/subscription/`. 운영사 명령 `npm run subscription -- 목록 <고객사 ID>`(켜기·종료일·취소·크레딧·바로잡기). 새 업무 모듈은 화면·API 앞에서 `requireSubscribed`를 부르고, 이벤트 받는 모듈은 `registerSubscriber(이름, 처리, { module })`로 업무 모듈을 함께 등록. 이벤트 테스트는 `test/subscription-fixture.ts`의 `subscribeForTest`로 시험 모듈을 구독시킴. `db:seed` 샘플 회사는 9개 모듈 구독.
  - 조직도 도식 출력 `/org-print`(공통 틀 밖, 배치 계산 `src/lib/org-diagram.ts`, 저장 단추 `org-print/toolbar.tsx`).
  - 인사 기본 화면은 `src/app/(app)/hr/`(서버 액션 `hr/actions.ts`, 선택지 `hr/options.ts`), 화면용 조회·편집은 `core-hr/hr-views.ts`. 사원 선택은 "사번 이름" 입력.
  - 디자인: 토큰·부품은 `src/app/globals.css` 한 곳(견본 `/design`, 개발 모드만). 새 화면은 `.page-head`·`.panel`·`.btn`(.secondary/.danger)·`.alert`·`.badge`를 쓰고 색을 직접 적지 않는다. 색을 바꾸면 `npm run design:contrast`.
  - 로그인한 화면은 `src/app/(app)/`(레이아웃 = 공통 틀, `shell.ts`의 `loadShell`로 역할·구독 모듈·시간대), 설정 화면 `settings/`(서버 액션 `settings/actions.ts`, 결과 표시 부품 `settings/forms.tsx`). 새 업무 모듈 화면은 `/modules/<코드>` 자리를 대신한다. 감사 로그 종류 이름은 `auth/audit-labels.ts`에 더한다.
  - 운영사 고객사 개통·목록은 `src/modules/operator/`, 명령 `npm run tenant -- 개통 --이름 "회사명" --관리자 이메일 [--모듈 hris,hr_ops --시작일 YYYY-MM-DD --근거 "..."] [--확인]`, `npm run tenant -- 목록`. 고객사 생성은 한 트랜잭션(`setupTenant`). 운영 모드에서도 실행됨.
  - 이벤트는 `src/modules/events/`. Core HR 변경 이벤트는 `core-hr/change-events.ts`가 만든다. 매일 처리: `npm run events:daily`.
  - DB 구조를 바꾸면 `npm run db:generate`로 마이그레이션을 만든다.
  - 과거 이력 이관 시험은 `migration/history-a~d.test.ts`(공통 준비 `src/test/history-suite.ts`)로 나눠 동시에 돈다. 한 파일이 너무 길어지면 같은 방식으로 나눈다.
  - 이 PC에서 PGlite 새로 만들기가 6~40초로 느리다. 테스트는 `src/test/global-setup.ts`가 만든 저장본(.data/test-template.tar)을 불러와 쓴다(약 0.6초).
  - Biome은 Markdown을 제외한다(표 모양을 바꾸므로).
  - 이 PC의 Bash에서 SQL·따옴표가 많은 heredoc이 깨지는 경우가 있다. 긴 내용은 Write로 파일을 만든다.
  - 사용자에게 보이는 설명은 모두 한국어로 쓴다.
- 작업을 마칠 때 이 "현재 상태"를 갱신한다.
