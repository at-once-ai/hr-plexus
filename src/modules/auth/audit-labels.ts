// 감사 로그 종류의 한국어 이름과 묶음(PRD 14.4-10, 1-1 감사 로그 조회 화면).
// 새 종류를 남기면 여기에 이름을 더한다. 없는 종류는 원래 값을 그대로 보여 준다.

export const AUDIT_LABELS: Record<string, string> = {
  "certificate.settings": "증명서 발급기관·직인 변경",
  "certificate.preview": "증명서 미리보기",
  "certificate.issue": "증명서 발급",
  "certificate.download": "증명서 원본 다운로드",
  "certificate.view": "증명서 상세 열람",
  "certificate.revoke": "증명서 취소",
  "certificate.list": "증명서 발급 대장 조회",
  "certificate.targets": "증명서 발급 대상 조회",
  "certificate.keys_rotate": "증명서·직인 키 교체",
  "record.settings": "카드 수집 항목 변경",
  "record.list": "인사기록카드 목록 열람",
  "record.view": "인사기록카드 열람",
  "record.history": "인사기록카드 이력 열람",
  "record.change": "인사기록카드 수정",
  "record.request": "인사기록카드 변경 요청",
  "record.request_view": "인사기록카드 요청 열람",
  "record.approved": "인사기록카드 요청 승인",
  "record.rejected": "인사기록카드 요청 반려",
  "record.cancelled": "인사기록카드 요청 취소",
  "record.keys_rotate": "인사기록카드 키 교체",
  "login.success": "로그인",
  "login.fail": "로그인 실패",
  "login.lock": "로그인 잠김",
  "login.locked": "잠긴 계정 로그인 시도",
  "login.retired": "퇴사자 로그인 시도",
  "login.disabled": "사용 중지 계정 로그인 시도",
  logout: "로그아웃",
  "password.change": "비밀번호 변경",
  "password.change_fail": "비밀번호 변경 실패",
  "access.denied": "권한 밖 요청 거부",
  "account.create": "계정 만들기",
  "account.unlock": "잠금 해제",
  "account.reset_password": "비밀번호 재설정 메일 요청",
  "account.invite.send": "계정 초대 메일 발급",
  "account.invite.accept": "계정 초대 수락",
  "password.reset.request": "비밀번호 재설정 메일 발급",
  "password.reset": "비밀번호 재설정 완료",
  "account.disable": "계정 사용 중지",
  "account.enable": "계정 다시 사용",
  "role.assign": "역할 주기",
  "role.remove": "역할 빼기",
  "settings.directory_public": "조직도 공개 설정",
  "audit.view": "감사 로그 조회",
  "view.change": "발령 사원 정보 열람",
  "view.employee": "사원 정보 열람",
  "view.employee_history": "사원 이력 열람",
  "view.employee_list": "사원 목록 열람",
  "view.org_chart": "조직도 열람",
  "view.org_chart_print": "조직도 출력",
  "change.create": "발령 작성",
  "change.confirm": "발령 확정",
  "change.reject": "발령 반려",
  "change.cancel": "발령 취소",
  correction: "정정",
  "code.create": "코드 추가",
  "code.close": "코드 폐지",
  "migration.validate": "데이터 이관 검사",
  "migration.apply": "데이터 이관",
  "migration.history.apply": "과거 이력 이관",
  "migration.history.revert": "과거 이력 되돌리기",
  "migration.result.view": "이관 결과 열람",
  "event.redeliver": "이벤트 다시 보내기",
  "tenant.open": "운영사 개통",
  "tenant.name_change": "고객사 표시 이름 변경(운영사)",
  "tenant.archive": "고객사 정리 보관(운영사)",
  "subscription.start": "구독 시작(운영사)",
  "subscription.end_change": "구독 종료일 변경(운영사)",
  "subscription.cancel": "구독 예약 취소(운영사)",
  "credit.correct": "크레딧 바로잡기(운영사)",
};

// 화면 거르기용 묶음. 앞부분이 같은 종류를 함께 고른다.
export const AUDIT_GROUPS = [
  { key: "certificate", label: "증명서 발급", prefixes: ["certificate."] },
  { key: "record", label: "인사기록카드", prefixes: ["record."] },
  { key: "login", label: "로그인·보안", prefixes: ["login.", "logout", "password.", "access."] },
  { key: "account", label: "계정·역할", prefixes: ["account.", "role."] },
  { key: "settings", label: "회사 설정", prefixes: ["settings."] },
  { key: "view", label: "개인정보 열람", prefixes: ["view.", "migration.result.view"] },
  { key: "change", label: "인사 변경·정정", prefixes: ["change.", "correction", "code."] },
  { key: "migration", label: "데이터 이관", prefixes: ["migration."] },
  {
    key: "operator",
    label: "운영사 처리",
    prefixes: ["tenant.", "subscription.", "credit."],
  },
  { key: "audit", label: "감사 로그 조회", prefixes: ["audit."] },
] as const;

export type AuditGroupKey = (typeof AUDIT_GROUPS)[number]["key"];

export function auditLabel(action: string) {
  return AUDIT_LABELS[action] ?? action;
}

const TARGET_LABELS: Record<string, string> = {
  certificate: "증명서",
  user: "계정",
  employee: "사원",
  org: "조직",
  change: "발령",
  code: "코드",
  tenant: "회사",
  subscription: "구독",
  credit: "크레딧",
  event: "이벤트",
};

export function auditTargetLabel(targetType: string | null) {
  return targetType ? (TARGET_LABELS[targetType] ?? targetType) : "";
}
