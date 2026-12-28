# 1-9 고객센터 연결 구현·검증 기록

| 항목 | 내용 |
|---|---|
| 기준 PRD | `PRD v1.30.88` (4.3, 14.7 1-9, 13장 미결 14) |
| 확정일 | 2026-12-28 (S1~S4 사용자 승인) |
| 선행 상태 | PR #80 병합(`main` `1a420cb`, CI `52247709842` 성공) |

## 결정 사항 (S1~S4)

| 번호 | 영역 | 기준 |
|---|---|---|
| S1 | DB 전용 읽기 함수 (`0055_support_announcements.sql`) | `operator_announcements`·`operator_announcement_requests`에 대한 `PUBLIC`·`app_user` 직접 조회 차단은 유지한다(`0028`). `app_published_announcements(p_limit)` `SECURITY DEFINER` 함수(`SET search_path = pg_catalog, public, pg_temp`)를 통해서만 활성 고객사(`tenants.archived_at IS NULL`)와 활성 사용자(`users.disabled_at IS NULL`, 사원 연결 시 재직·휴직 상태) 문맥에서 `status = 'published'` 공지의 최소 7개 컬럼(`id`, `kind`, `title`, `body`, `maintenance_start`, `maintenance_end`, `published_at`)만 반환한다(`draft`/`withdrawn`/운영사 계정 ID `created_by`·버전·상태 비노출, 장애 우선·최신 게시순, 상한 1~100). |
| S2 | 외부 고객지원 연결 (`src/config/env.ts`, `src/modules/support/links.ts`) | `SUPPORT_PORTAL_URL`(선택)과 `SUPPORT_EMAIL`(선택) 환경변수로 외부 고객지원 서비스를 연결한다. URL은 `https://` 스킴만 허용하며 `http:`, `javascript:`, `data:`, `vbscript:`, 자격정보(`user:pass@`), 제어문자, 공백, 2048자 초과를 모두 차단한다. 잘못된 환경변수가 들어와도 원문 값을 오류에 노출하지 않고 UI에서는 링크를 렌더링하지 않는다. 외부 스크립트·위젯·iframe·자동 외부 요청은 0건을 유지한다. |
| S3 | 고객사 화면·API 통합 | 공통 좌측 메뉴 `"지원 > 고객센터 · 공지"`, 고객사 홈(`/`) 게시 공지 배너, `/support` 공지·문의 화면, `GET /api/support/announcements`(`Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`)를 제공한다. 미로그인·비활성·퇴사·임시 비밀번호 변경 필요 계정을 차단하고, 공지 본문은 일반 텍스트(`white-space: pre-wrap`)로만 표시한다. 운영사 콘솔에서 게시·철회하면 고객사 홈 배너와 `/support`에 즉시 반영된다. |
| S4 | 외부 서비스 선정 전 운영 방식 | 외부 고객지원 서비스(미결 14: 채널톡·Zendesk 등) 선정 전에는 환경변수를 비워 안내 모드로 동작하며, 서비스 확정 후 `SUPPORT_PORTAL_URL`/`SUPPORT_EMAIL` 설정만으로 즉시 전환한다. 사내 인사·규정 문의는 HR 헬프데스크(`/helpdesk`)·사내 HR 창구로 구분 안내한다. |

## 검증 결과 (2026-12-28 로컬 완료, GitHub PR CI 별도)

| 항목 | 결과 |
|---|---|
| 독립 보안·PRD 검토 | 1차 막음 1건(`SUPPORT_EMAIL` 화이트리스트 검증)·권장 6건 보완 → 2차 권장 2건(`.alert.danger`·`supportConfig` 제어문자 원문 검증) 보완 → 최종 **막음 0건·권장 0건** |
| 사전 검사 | `deps:check` 취약점 0건, `npm run check`(Biome + 금지 코드 575파일)·`npm run typecheck`·`npm run design:contrast`(46/46)·`npm run ci:test`(58/58) 통과 |
| 단위·DB·API 시험 | 5파일 18건 통과(`links.test.ts` 5건, `announcements.test.ts` 3건, `api/support/announcements/route.test.ts` 4건, `function-search-path.test.ts` 4건, `env.test.ts` 2건) |
| 실제 PostgreSQL 18 | `0055_support_announcements` 적용 및 `supportAnnouncementPostgresCases`(`app_user` 직접 조회 `42501` 차단·전용 함수 `published` 최소 반환·장애 우선·철회 즉시 제외·비활성/임시비밀번호/퇴사/보관 고객사 차단) + 기존 전체 회귀 통과 |
| 브라우저 E2E | 새 합성 DB(`.data/support-1-9-browser-db`)에서 5/5 통과: ① 미로그인 `/support` 리다이렉트·API `401` 차단 ② 초기 0건·좌측 메뉴·`https://` 안전 링크(`noopener noreferrer`)·`mailto:` ③ 운영사 콘솔 게시 → 홈 배너·`/support`·API 즉시 반영 및 `<script>` 평문 처리 ④ 1440/390px 라이트·다크 레이아웃(가로 넘침 0) ⑤ 운영사 철회 → 홈 배너·`/support` 즉시 사라짐. 페이지 오류 0, 외부 요청 0 |

## 한계·운영 전 할 일

- 외부 고객지원 서비스(미결 14)는 아직 선정되지 않아 기본값은 안내 모드다. 선정 후 `SUPPORT_PORTAL_URL`(`https://`)과 `SUPPORT_EMAIL`을 운영 환경변수에 등록한다.
- 외부 고객지원 서비스로 이동한 뒤 작성되는 문의 내용의 개인정보 처리·위탁 조건은 11장 보안·법무 검토와 함께 확인한다.
