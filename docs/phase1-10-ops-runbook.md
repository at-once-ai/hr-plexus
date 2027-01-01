# 1-10 운영 환경 배포·백업·복구·장애 대응 Runbook

| 항목 | 내용 |
|---|---|
| 기준 PRD | `PRD v1.30.90` (11.1, 13장 미결 5, 14.1, 14.4-13, 14.7 1-10) |
| 기준 클라우드 | **AWS 서울 리전(`ap-northeast-2`)** — PostgreSQL 18 + 컨테이너(App Runner 또는 ECS Fargate + ALB HTTPS) + Amazon SES(`ap-northeast-2`) + AWS Secrets Manager |
| 이식성 | 앱 코드·`Dockerfile`·`DATABASE_URL` 연결은 클라우드 중립 표준 PostgreSQL 18 규격이므로 네이버클라우드(Cloud DB for PostgreSQL + VPC) 등 타 클라우드로 동일하게 배포 가능 |
| 주의 | 실제 유료 AWS 계정 생성·프로비저닝·실발송(SES/LLM/카카오톡/본인인증)은 별도 승인 후 진행(O6) |

---

## 1. 권장 운영 아키텍처 (AWS 서울 리전 기준)

```text
[브라우저 (HTTPS)]
   │
   ▼  TLS 1.2+ (ACM 인증서, HTTP 80 → HTTPS 443 리다이렉트)
[ALB / 리버스 프록시]
   │  - X-Forwarded-Proto: https
   │  - X-Forwarded-Host: <공식 도메인> (운영사 콘솔은 Host 헤더를 OPERATOR_ORIGIN과 일치하게 보존)
   │  - X-Operator-Proxy-Token / X-Operator-Client-Ip 덮어쓰기(운영사 호스트 전용)
   │  - X-Hr-Verify-Proxy / X-Hr-Client-Ip 덮어쓰기(증명서 공개 확인 경로)
   ▼
[Next.js Standalone 컨테이너 (Dockerfile runner, non-root, :3000)]
   │  - 실행 명령: node server.js (개발 PC는 npm run dev, 컨테이너/standalone은 node .next/standalone/server.js)
   │  - 환경변수: AWS Secrets Manager / Parameter Store 주입 (이미지에 비밀값 금지)
   │  - 헬스체크: GET /api/health (Cache-Control: no-store, 내부 오류 비노출)
   ▼  VPC 프라이빗 서브넷 + TLS(DATABASE_SSL_MODE=verify-full + CA 인증서)
[PostgreSQL 18 (ap-northeast-2)]
   - 스토리지 암호화(KMS) · 자동 일일 스냅샷 + WAL 시점 복구(PITR)
```

> **Amazon RDS for PostgreSQL 18 비슈퍼유저 호환성 (`0056_rds_rls_compat.sql` 반영 완료):**  
> `0020`, `0021`, `0022`, `0024`, `0025`, `0026`, `0027`, `0030`의 `BYPASSRLS`·`SET row_security = off`·슈퍼유저 전용 역할 속성을 제거하고 명시적 최소 권한 RLS 정책(`TO app_user` 한정 + 운영사 조회 역할 5종별 허용 표 `FOR SELECT` 정책)과 `pg_auth_members` 활성/비권한 멤버십 차단으로 정비했다.  
> 실제 PostgreSQL 18에서 Amazon RDS `rds_superuser`와 동등한 비슈퍼유저(`NOSUPERUSER NOBYPASSRLS CREATEROLE`) 마스터 계정으로 `0000`~`0056` 전체 마이그레이션 최초 적용·`0055`→`0056` 업그레이드 및 최소 권한 런타임 계정(`hr_app_runtime`)의 핵심 앱 경로(`login`·`getSession`·`consumeEmailToken`·`ContractExternal`·`verifyCertificate`·`withTenantSystemSession`·운영사 함수 7종·보관 검사)와 `prod:preflight`를 자동 회귀(`scripts/rds-compat-postgres-cases.mts`)로 검증한다.  
> 실제 AWS 계정·RDS 프로비저닝 승인(O6) 후에는 스테이징 RDS에서 `db:migrate` + `prod:preflight` + `db:backup:verify`를 1회 실측하고 운영으로 전환한다.

---

## 2. 배포 전 필수 절차

### 2.1 DB 역할·권한 초기화 확인
1. PostgreSQL 18 인스턴스(UTF-8, `ap-northeast-2`)를 생성하고 퍼블릭 액세스를 차단한다.
2. 운영 CLI 전용 이미지(`docker build --target cli`)로 마이그레이션 적용(마스터/마이그레이션 전용 계정 사용):
   ```bash
   NODE_ENV=production DATABASE_URL="postgresql://..." DATABASE_SSL_MODE=verify-full npm run db:migrate
   ```
   - **원자성 주의:** 비슈퍼유저 소유권 이전을 위한 일시 `GRANT`/`REVOKE`가 실패 시 즉시 롤백되도록 마이그레이션은 반드시 `npm run db:migrate`(Drizzle 파일 단위 트랜잭션) 또는 `psql --single-transaction`으로만 적용한다.
3. **권장 — 최소 권한 런타임 로그인 계정 분리 및 `TEMP` 권한 축소:**
   - 앱 서버(`runner`)는 테이블 소유자(마스터) 대신 별도 비슈퍼·비소유자 로그인 계정(예: `hr_app_runtime`)으로 연결하고, 아래 최소 권한만 부여한다(`INHERIT FALSE` 필수):
     ```sql
     CREATE ROLE hr_app_runtime LOGIN PASSWORD '<strong-secret>'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     GRANT USAGE ON SCHEMA public TO hr_app_runtime;
     GRANT app_user TO hr_app_runtime WITH SET TRUE, INHERIT FALSE;
     GRANT operator_auth TO hr_app_runtime WITH SET TRUE, INHERIT FALSE;
     GRANT EXECUTE ON FUNCTION public.app_verify_certificate(text, text, text) TO hr_app_runtime;
     -- 채용 접수(2-3b, 0063). 운영에서는 아직 접수가 닫혀 있다.
     GRANT EXECUTE ON FUNCTION public.app_career_tenant(text), public.app_career_rate(uuid, text, text), public.app_career_file_rate(text), public.app_ats_schedule_tenant(text),
       public.app_ats_purge_unconfirmed() TO hr_app_runtime;
     GRANT USAGE ON SCHEMA drizzle TO hr_app_runtime;
     GRANT SELECT ON TABLE drizzle.__drizzle_migrations TO hr_app_runtime;
     ```
     (`operator_tenant_reader`·`operator_archive_check_owner` 등 운영사 내부 `SECURITY DEFINER` 소유 역할 5종은 활성 멤버십이 금지되므로 절대 부여하지 않으며, `app_user`의 `app_verify_certificate` 차단도 그대로 유지된다.)
   - 실제 운영 DB에서는 임시 표 가림 공격 표면을 더 줄이기 위해 `app_user`의 `TEMP` 권한을 추가 회수한다(테스트 호환상 기본 마이그레이션에서는 유지):
     ```sql
     REVOKE TEMP ON DATABASE <db_name> FROM PUBLIC, app_user;
     ```
4. **배포 전 필수 사전 점검 (`prod:preflight`):**
   ```bash
   npm run prod:preflight
   ```
   - `NODE_ENV=production`, `DATABASE_URL` + TLS(`verify-full`/`require`, 위험 쿼리 파라미터 차단), 5개 도메인 암호화 키 + 프록시/HMAC 키 형식 및 도메인 간 키 미중복, `OPERATOR_ORIGIN`(HTTPS), `mock` 모드 차단, 개발·시험 전용 변수 부재, 마이그레이션 전수 적용(`0000`~`0056`), `app_user`의 `public` CREATE 차단, DB 내부 역할 7종의 최소 권한·멤버십 검증, `PUBLIC` RLS 정책 0건·`row_security` 재정의 0건·비초기 표 보관 검사 무결성, `app_user`↔`operator_auth` 양방향 `42501` 표 격리를 자동 검증한다(비밀값 출력 0).

### 2.2 리버스 프록시(ALB/Nginx) 보안 헤더 규칙
- 클라이언트가 보낸 아래 헤더는 **프록시 입구에서 무조건 제거한 뒤 신뢰 값으로 덮어쓴다:**
  - 공통: `X-Forwarded-Proto`, `X-Forwarded-Host`
  - 운영사 콘솔(`/operator/*`): `X-Operator-Proxy-Token`, `X-Operator-Client-Ip` (또한 `Host` 헤더를 `OPERATOR_ORIGIN`과 일치하게 보존)
  - 증명서 공개 확인(`/api/certificates/verify`): **`X-Hr-Verify-Proxy`**, **`X-Hr-Client-Ip`** (`src/modules/hris/certificates/verification.ts` 기준)
  - 채용 접수(`/api/careers/*`): `X-Ats-Proxy-Token`, `X-Ats-Client-Ip` (토큰은 `ATS_PROXY_TOKEN`)
- 운영사 콘솔(`/operator/*`)은 별도 호스트(`OPERATOR_ORIGIN`, 예: `https://ops.example.com`) + 사내 VPN/허용 IP 대역으로만 개방한다.
- 채용 페이지와 그림 주소(`/careers/*`, `/api/careers/picture`, `/api/careers/icon`)는 로그인 없이 열리고 앱에 조회 횟수 제한이 없다(2-3h-4). 잡포털에 붙인 공고가 열릴 때마다 사진·로고·아이콘 요청이 온다(2-3h-5). 접수를 열기 전에 프록시에서 IP별 요청 제한을 정한다.
- 앱의 `src/proxy.ts`가 모든 응답에 CSP nonce, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`를 자동 부여한다.

### 2.3 일일 정기 배치 스케줄러
- 매일 고객사 기준 자정 이후(예: KST 00:05) CLI 타깃 이미지(`docker build --target cli`)로 아래 명령을 1회 실행한다(AWS EventBridge Scheduler → ECS RunTask 또는 Cron):
  ```bash
  npm run events:daily
  ```
- 발령 효력 발생 이벤트 발행·전달(`tenants` 전 고객사 목록 조회)과 만료된 증명서 빈도 제한 기록(`hr_certificate_rate_limits`) 정리, 6개월 지난 출퇴근 위치 확인 결과 삭제, 제출을 마치지 못한 채용 지원서와 첨부 삭제를 수행하므로, 앱 런타임 계정(`hr_app_runtime`)이 아니라 **마이그레이션/배치 전용 DB 계정**으로 실행한다.

---

## 3. 백업·복구 정책 및 리허설 절차

### 3.1 백업 기준 (11.1 전문가 검토 전 잠정 표준)
| 항목 | 목표 기준 | 비고 |
|---|---|---|
| 자동 백업 | 매일 1회 자동 스냅샷 + 트랜잭션 로그(WAL) 연속 백업 | RDS 자동 백업 또는 WAL 아카이빙 |
| 보관 기간 | 최소 7일 ~ 권장 35일 | 법정 보관 기간은 11.1·11.2 검토 후 확정 |
| 복구 목표 | **RPO ≤ 5분 (PITR)** / **RTO ≤ 1시간** | 리허설로 주기적 실측 |
| 키 분리 보관 | **5개 도메인 AES-GCM 키는 DB 백업과 완전히 분리**해 Secrets Manager/KMS에 보관 | DB 백업만 유출되어도 평문 복호화 불가 |
| 소유자·역할 보존 | **절대 `--no-owner`를 쓰지 않는다.** Amazon RDS는 스냅샷/PITR 복구 시 역할이 함께 복원되며, 논리 복원(`pg_restore`)이 필요할 때는 비슈퍼유저 제약으로 `pg_dumpall --roles-only`(`pg_authid` 접근 불가) 대신 역할 초기화 SQL 또는 `db:migrate` 선적용 후 복원한다(자체 관리형 PG는 `pg_dumpall --roles-only` 사용 가능) | `SECURITY DEFINER` 함수의 최소 권한 소유자(`operator_tenant_reader` 등)가 마스터 계정으로 승격되는 사고 방지 |

### 3.2 정기 복구 리허설 (분기 1회 이상 권장)
1. 로컬·스테이징 실제 PostgreSQL 18에서 자동 복구 리허설 스크립트를 실행한다:
   ```bash
   POSTGRES_TEST_URL="postgresql://postgres@127.0.0.1:5432/hr_plexus_test" npm run db:backup:verify
   ```
   - `pg_dump --format=custom`(소유자 보존, 비밀번호는 `PGPASSWORD` 환경변수로 분리 전달) → 새 빈 DB `pg_restore` → 모든 `SECURITY DEFINER` 함수의 `pg_proc.proowner` 일치 · `operator_auth` 함수 호출 · 별도 키로 암호화 인사기록카드 복호화 · 테넌트 RLS 격리 · `app_user`의 `operator_announcements` `42501` 차단 · `app_published_announcements()` 조회를 자동 확인한다.
2. 운영 복구 시에는 기존 인스턴스를 덮어쓰지 않고 **새 임시 인스턴스로 시점 복구(PITR)** → `prod:preflight` 및 데이터 정합성 확인 → 트래픽 전환 순서로 진행한다.

---

## 4. 장애·침해사고 대응 및 키 교체 절차

### 4.1 장애 발생 시
1. 운영사 콘솔(`/operator/announcements`)에서 **장애 공지** 작성·재인증 게시 → 모든 고객사 홈 배너·`/support`에 즉시 노출.
2. `/api/health` 상태, 앱 로그(개인정보·비밀값 미포함), DB 연결 수·CPU·디스크·잠금 대기(`pg_stat_activity`) 확인.
3. 복구 완료 후 운영사 콘솔에서 장애 공지 철회(고객사 화면에서 즉시 사라짐) 및 원인·재발 방지 기록.

### 4.2 침해사고·유출 의심 시 (PRD 11.1)
1. **즉시 격리(0~1시간):** 의심 계정·세션 강제 종료, 프록시 토큰/운영사 접근 차단, 감사 로그(`audit_logs`, `operator_audit`) 및 접근 로그 원본 보존.
2. **영향 범위 조사(1~24시간):** 유출 대상 고객사·개인정보 항목·암호화 여부 확인.
3. **법정 신고·통지(72시간 이내):** 개인정보보호법 제34조에 따라 유출 인지 후 **72시간 이내** 개인정보보호위원회/KISA 신고 및 정보주체(및 위탁 고객사) 통지.
4. **키 교체(로테이션):** 노출 의심 도메인 키의 새 버전을 추가하고 전용 CLI(`record:keys rotate`, `helpdesk:keys rotate`, `operator 키교체`)로 재암호화·검증 완료 후 구버전 키 제거(이전 키는 검증 완료 전 삭제 금지).
