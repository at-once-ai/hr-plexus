# 의존성 보안 보완·CI 복구 (2026-12-09)

상태: **PR #13 사용자 병합 완료**, merge `d5af2c3`(2026-12-09). 병합 main CI [48206635999](https://github.com/at-once-ai/hr-plexus/actions/runs/48206635999) 성공 확인. 자동 병합하지 않았음.

## 범위

- 최신 main `73fe758` 기준. 사용자 승인: 의존성 보완 및 CI 복구 우선 진행.
- GHSA-2756-j7rr-9464: unzipper <=0.12.3의 형제 경로 접두사 우회. 공식 advisory의 최초 패치 버전은 0.12.4다.
- ExcelJS4.4.0은 유지하고 해당 하위 unzipper만 0.12.5로 고정 override한다. 하향 설치·보안 검사 완화·높음 취약점 예외는 하지 않는다.
- 기존 DB·실제 SES·기능/권한/화면은 변경하지 않는다. 다른 라이브러리의 추가 업데이트는 분리한다.

## 검증 순서

1. 재설치와 deps:check, check, typecheck.
2. 독립 보안·PRD 검토, 지적 보완 시 재검토.
3. 고정된 변경에서 Zip Slip 회귀, ExcelJS 호환성, 전체 회귀(최대 worker2), 격리 PostgreSQL18, 운영 빌드.
4. 기록·커밋·푸시·PR 생성 후 GitHub CI 확인. 자동 병합하지 않는다.

## 검증 결과

| 검사 | 결과 |
|---|---|
| deps:check | 심각0·높음0·보통5. 기존 archiver/glob 예외의 하위집합(rimraf 제거) |
| 잠금 변경 검토 | 기존 버전 변경 unzipper 및 bluebird만. 나머지는 해당 하위 트리 추가/제거 |
| check / typecheck | 통과. 기존 CSS 경고8건 유지, CSS 변경 없음 |
| 사전 집중 회귀 | 두 추출 API의 형제 접두사/역슬래시 우회 차단·정상 파일 보존, ExcelJS 버퍼 및 스트림 호환3건 통과 |
| 독립 보안·PRD 검토 | general 에이전트에 security-prd-reviewer 읽기 전용 지침 전달. 차단/권장 지적 없음 |
| 검토 후 전체 회귀 | 36개 파일375개 통과(1105.85초). `.data/test-deps-security-r2.log`. 최초 실행은 서버 재시작으로 중단(통과 아님), 로그 `.data/test-deps-security.log` 보존 |
| 격리 PostgreSQL18 | 기존25종+운영사20종 통과, 일회용 클러스터 종료 확인. `.data/deps-security-postgres-r2.log` |
| 운영 빌드 | Next16.5.0 빌드·타입·페이지 생성 통과. 별도 빌드용 DB 경로 사용. `.data/deps-security-build-r2.log` |
| GitHub CI | [PR #13](https://github.com/at-once-ai/hr-plexus/pull/13), 코드 `4554896`의 [48202399504](https://github.com/at-once-ai/hr-plexus/actions/runs/48202399504)·문서 포함 `49ced81`의 [48204187752](https://github.com/at-once-ai/hr-plexus/actions/runs/48204187752)·병합 main의 [48206635999](https://github.com/at-once-ai/hr-plexus/actions/runs/48206635999) 모두 성공 |

화면/CSS/앱 기능은 변경하지 않았으므로 이번 보완의 시각 검증은 제외한다. 기존 1-5b·1-6 브라우저 미확인 상태는 유지한다. 기존 사용자 DB와 실제 SES는 열거나 발송하지 않았다.
