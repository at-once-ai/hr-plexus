# ExcelJS 스트림 조기 종료 호환 보완

2026-12-10 · 사용자 “응 진행해줘” 승인 · PRD v1.30.4 선반영. 구현/최종 검증 전.

## 범위

- ExcelJS 4.4.0 / unzipper 0.12.5 유지. 실제 readable 종료 전의 조기 end를 완료로 취급하지 않는 최소 고정 패치.
- 설치 시 버전과 원본 SHA-256을 확인하고 재현 가능한 패치 적용. 이미 승인된 결과이면 멱등 성공, 다른 내용이면 실패. 신규 패키지/포크 교체 없음.
- pause/resume 흐름 제어 유지. 수동 node_modules 편집·하향·시험 제외/재시도/통과 목적 지연 금지.
- 기존 버퍼 저장/읽기와 Zip Slip 두 추출 경로 검증 유지.
- D11-4 미커밋 구현/첫 실패 로그와 기존 확인 DB 보존. 신규 UI/HTTP·실제 API 호출·고객 데이터 없음.

## 근거와 한계

직접 확인: npm 최신 ExcelJS4.4.0, unzipper0.12.5. ExcelJS master와 4.4.1-prerelease.0의 iterate-stream에도 즉시 end 처리 유지.

- https://github.com/exceljs/exceljs/issues/3064
- https://github.com/exceljs/exceljs/issues/2790
- https://github.com/exceljs/exceljs/pull/3031 — pause 제거, 미병합. 메모리 사용 영향으로 채택하지 않음.
- https://github.com/exceljs/exceljs/pull/3095 — 버퍼 소진 접근, 미병합. 자체 검증 없이 채택하지 않음.

외부 반복 통과 수치는 로컬 검증이 아니다. 단순 readableEnded 조건도 손상 입력의 대기/오류까지 안전하다는 증거는 아니며 격리 시험으로 확인한다. 접근이 불가능했던 별도 포크의 변경은 근거로 사용하지 않는다.

## 검증 순서

1. 원본 실패 격리 재현, 패치 적용 전후 비교. 결과를 덮어쓰지 않는다.
2. 설치 멱등성·잘못된 버전/해시 거부·정상 end/조기 end·오류 전파·잘린 ZIP의 유한 종료.
3. 원본 단일 청크와 파일 입력 반복, 다중 시트/공유문자열/행·시트 이름 완전성. 반복의 실패를 재시도 성공으로 숨기지 않는다.
4. 사전 deps/check/typecheck → 독립 보안/PRD 검토·보완·재검토.
5. 변경분 고정 후 전체 회귀/실제 PostgreSQL/빌드 재실행. 신규 UI 없는 이번 단계는 브라우저 미실시로 명시.
6. 실제 결과로 PRD/계획/README/CLAUDE/검증 기록 갱신, 커밋·푸시. 부분 기반을 1-7 전체완료로 표현하지 않는다.

## 검증 결과

아직 미실행. 최종 기록은 이 절과 docs/phase1-7-answer-verification.md에 남긴다.
