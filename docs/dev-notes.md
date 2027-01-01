# 개발 메모

코드·시험·확인 서버를 다룰 때 읽는다. 기능의 기준은 PRD와 계획서다.

## 코드 구조

- 모듈은 `src/modules/<이름>/`이고 다른 모듈은 `index.ts`로만 가져다 쓴다(브라우저용은 `client.ts`). Core HR, 인증·권한·감사 로그는 `core-hr`, `auth`.
- 로그인한 화면은 `src/app/(app)/`(틀은 `shell.ts`의 `loadShell`), 운영사 화면은 `src/app/operator/`.
- 새 업무 모듈의 화면·API 앞에서 `requireSubscribed`를 부른다. 이벤트를 받는 모듈은 `registerSubscriber(이름, 처리, { module })`로 등록한다.
- 새 감사 로그 종류는 `auth/audit-labels.ts`에 한국어 이름을 더한다.
- 자동 번호(조직 코드·코드표·사번)는 `core-hr/org-codes.ts`, 이관의 빈칸 채우기는 `migration/auto-numbers.ts`. 조직 코드 정정은 `correctOrgCode`.
- `operator/commands.ts`는 명령 전용이라 웹에서 가져오지 않는다.
- AI 호출은 서버의 공통 창구(`src/modules/ai`)만 쓴다. 키가 있다는 이유로 호출하거나 모델을 자동으로 바꾸지 않는다(PRD 14.13).

## DB

- 모든 DB 작업은 문맥 안에서 한다: 시스템 처리는 `withTenant`, 로그인 사용자는 `withSession`, 시험은 `withUser`. 문맥이 없으면 RLS가 아무것도 보여 주지 않는다.
- 새 테이블에는 `tenant_isolation`·`actor_required` 정책을 넣고, 사원 정보면 `user_scope`도 넣는다(`0003_auth_rls.sql`).
- 새 DB 함수에는 반드시 `search_path=pg_catalog,public,pg_temp`를 지정한다.
- 구조를 바꾸면 `npm run db:generate`로 마이그레이션을 만든다.
- PGlite DB 하나를 두 프로그램이 함께 열지 않는다. 운영은 `DATABASE_URL`의 PostgreSQL을 쓴다(`phase1-10-ops-runbook.md`).

## 화면

- 디자인 토큰·부품은 `src/app/globals.css`와 `workspace.css`, 견본은 `/design`(개발 모드). 색을 직접 적지 않는다. 주요 단추 `--action`, 왼쪽 메뉴의 라임 `--point`, 선택 표시 `--accent-soft`·`--select-line`. 색을 바꾸면 `npm run design:contrast`.
- 새 양식은 `src/app/form-tools.ts`의 `useFormAction`(오류 때 입력 유지), 채용 화면은 `useAtsForm`을 쓴다. 양식 초기값 `{}`를 부품 안에서 바로 넘기면 양식이 계속 비워진다.
- 칸을 나눈 양식은 `form grid-form`을 함께 쓴다. `grid-form`만 쓰면 배치가 깨진다.
- 운영 보안 헤더 때문에 인라인 스타일과 외부 글꼴·그림은 막힌다(`src/proxy.ts`).
- 조직도 도식(`org-diagram-svg.tsx`)은 출력과 PNG에도 쓰여 색을 직접 적고, 바탕은 테마와 관계없이 흰색이다.

## 시험

- 바뀐 부분만: `npx vitest run <경로> --maxWorkers=2`. 화면 관련은 `src/app`(약 30초).
- 실제 PostgreSQL: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/postgres-local.ps1`(임시 DB를 만들고 끝나면 정리).
- 메모리가 부족하면 60초 시간 초과가 이어지고 확인 서버도 멈출 수 있다. 무거운 시험 때는 서버와 브라우저를 끈다.
- 시험 DB는 저장본(`.data/test-template.tar`)을 불러와 쓴다. 이벤트 시험은 `subscribeForTest`로 모듈을 구독시킨다. `src/test/auth-fixture.ts`의 비밀번호는 `db:seed`의 것과 다르다.
- 오래 걸리는 시험 파일은 과거 이력 이관(`migration/history-a~d.test.ts`)처럼 공통 준비를 두고 나눠 동시에 돌린다.
- 엑셀 저장은 `migration/workbook-output.ts`의 `writeWorkbook`을 쓴다. ExcelJS는 `scripts/patch-exceljs.mjs`가 설치 때 고치므로 파일을 직접 고치거나 버전을 내리지 않는다.
- PDF 해석 라이브러리 버전을 올리면 `workers/pdf-pages.mjs`의 경고 문구(`LOST`)를 다시 확인한다.
- `docs/migration-guide.md`는 앱이 읽는 화면 원본이고, 오류 표는 시험이 실제 오류 분류와 맞춰 본다.

## 브라우저 시험과 화면 확인 (`.data/ec/`, Git 제외)

- 채용: 새 DB에서 `browser-apply` → `browser-applicants` → `browser-interview` 순서로 `<계정 도메인> <캡처 폴더>`를 주고, 전형 단계는 `seed-stages.mts <도메인>`(서버를 끄고 `ats-apply-run`으로)으로 자료를 넣고 `browser-stages <도메인> <캡처 폴더>`. 면접관 배정·교체는 그 DB의 새 복사본에서 `browser-interviewers <도메인> <캡처 폴더>` → `browser-draft <도메인>`(`browser-interview`는 0068 전 화면 기준이라 배정 부분이 맞지 않는다). 캡처 폴더에 `resume.pdf`가 있어야 하고(`.data/ats-g1-shots`에서 복사), 이전 기록 파일은 지우고 시작한다.
- 공고 꾸미기: `make-photo.cjs`로 위치 정보가 든 시험 사진을 만들고 `browser-looks.cjs <계정 도메인> <캡처 폴더>`. 같은 DB에서 다시 돌려도 된다.
- 공고 칸·복지·사진·잡포털용 HTML: `browser-sections.cjs`는 `browser-looks.cjs`를 마친 DB의 새 복사본에서 한 번만 돌린다(공고를 마감한다). 사진 편집기와 마감 팝업의 예외는 이어서 `browser-photos.cjs`.
- 경력·학력 조건과 복지 아이콘: `browser-criteria.cjs`도 `browser-sections.cjs`를 마친 DB의 새 복사본에서 한 번만 돌린다. 다시 볼 때는 `browser-criteria-tail.cjs`(잡포털 HTML·휴대폰)와 `browser-criteria-fix.cjs`(저장하지 않음)를 쓴다. 기본 복지를 늘릴 때는 `labels.ts`의 이름과 묶음, `benefit-icons.ts`의 그림, 0071의 개수 상한(70)을 함께 본다.
- 공고 그림은 로그인용(`/api/ats/picture`)과 공개용(`/api/careers/picture`)의 `Cross-Origin-Resource-Policy`가 다르다. 공개용만 다른 사이트에서 보인다.
- 다른 기능: `browser-ats`, `browser-headcount`, `browser-place`(이어서 `browser-place-stuck`), `browser-ui-polish`. 전자계약은 `dev-browser-*.ps1 <새 이름>`.
- 모든 화면 점검: `ui-audit.cjs <계정 도메인> <폴더> "" <역할>`을 두 역할씩 나눠 동시에 돌린다. 고른 화면만 찍을 때 `quick.cjs`, 모아 볼 때 `sheet.cjs`. Git Bash에서는 `MSYS_NO_PATHCONV=1`이 필요하다.
- 새 확인용 DB: `.data/ats-apply-env.json`의 `PGLITE_DATA_DIR`를 새 이름으로 바꾸고 `node .data/ats-apply-run.cjs npm run db:migrate`, `… db:seed`. 계정 도메인은 `db:seed`가 출력한다. 환경 파일의 값은 출력하지 않는다.

## 환경변수

목록과 설명은 `.env.example`. 기능을 켜는 값의 주의점만 적는다.

- `ATTENDANCE_LOCATION_MODE`: 운영 기본 꺼짐. 위치정보 사업 등록·신고를 법무가 확인하기 전에는 운영에서 켜지 않는다.
- `ATS_APPLY_MODE`: 개발 기본 mock, 운영은 disabled만. `ATS_*` 키가 없으면 지원서를 낼 수 없다.
- `ECONTRACT_KAKAO_MODE`: 개발 기본 mock, 운영 기본 disabled. `ACCOUNT_*` 키가 없으면 계약 작성과 회사 서명이 안 된다.
- `HELPDESK_MODEL_MODE`·`EMAIL_DELIVERY_MODE`: 개발은 mock.

## 명령

- 운영사: `npm run tenant -- 개통|목록`, `npm run subscription -- 목록 <고객사 ID>`, `npm run operator -- 생성|중지|복구|키검증|키교체`(`operator-auth-operations.md`).
- 암호화 키: `record:keys`(`record-card-keys.md`, `certificate-operations.md`), `helpdesk:keys`(`helpdesk-operations.md`). 앱을 끄고 백업한 뒤, 대상 DB를 분명히 지정하고 쓴다.
- 이관 시연: `npm run migration:demo -- standard 1000`, `-- history <고객사 ID>`, `-- check <고객사 ID> <날짜...>`. 파일은 `.data/시연파일/`.
- AI 평가: `helpdesk:evaluate`(무료, 오프라인), `ai:evaluate plan`(무료), `ai:evaluate run`(유료, 승인 필요).
- 매일 처리: `npm run events:daily`. 오래된 헬프데스크 문의 정리: `npm run helpdesk:expire`(대상 DB를 분명히 지정).

## 이 PC에서 주의할 점

- Bash에서 SQL이나 따옴표가 많은 긴 글은 깨질 수 있다. 파일로 만들어 쓴다.
- Biome은 Markdown을 검사하지 않는다.
