import { getTenantSettings, requirePermission } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { directoryAction } from "../actions";
import { adminView, NOT_ADMIN } from "../admin";
import { ActionForm } from "../forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "회사 설정 · HR 플랫폼" };

// 회사 설정(1-1 D9): 조직도 전사 공개만 바꾼다. 회사 이름·시간대는 운영사가 관리한다.
export default async function CompanyPage() {
  const data = await adminView(async (tx) => {
    await requirePermission(tx, "admin", { action: "settings.view" });
    const tenant = await getTenant(tx);
    const settings = await getTenantSettings(tx);
    return {
      name: tenant.name,
      timezone: tenant.timezone,
      directoryPublic: settings.directoryPublic,
    };
  });
  if (!data) {
    return (
      <main className="page">
        <h1>회사 설정</h1>
        <p>{NOT_ADMIN}</p>
      </main>
    );
  }
  return (
    <main className="page">
      <header className="page-head">
        <div>
          <h1>회사 설정</h1>
          <p className="muted">회사 기본 정보와 조직도 공개 범위를 확인합니다.</p>
        </div>
        <a className="btn secondary" href="/settings">
          설정 개요
        </a>
      </header>
      <section className="panel">
        <dl className="workspace-facts">
          <div>
            <dt>회사 이름</dt>
            <dd>{data.name}</dd>
          </div>
          <div>
            <dt>시간대</dt>
            <dd>{data.timezone}</dd>
          </div>
        </dl>
        <p className="hint">회사 이름·시간대를 바꾸려면 운영사에 문의하세요.</p>
      </section>

      <section className="panel" aria-labelledby="directory-title">
        <h2 id="directory-title">기본 디렉터리 공개</h2>
        <p>
          지금:{" "}
          <span className={`badge ${data.directoryPublic ? "success" : "info"}`}>
            {data.directoryPublic ? "켜짐" : "꺼짐"}
          </span>
        </p>
        <p className="muted">
          기존 디렉터리의 범위 밖 사원 기본정보(이름·소속·직위·직책) 조회를 허용하는 설정입니다.
          직급·고용형태·입사일·재직 상태·발령 이력의 조회 권한은 바뀌지 않습니다. 조직도 인원수는 이
          설정과 무관하게 모든 직원에게 표시되며, 이름·직책을 포함한 상세 조직도는 HR·경영진·현재
          조직장/리더·시스템 관리자만 선택할 수 있습니다.
        </p>
        <ActionForm
          action={directoryAction}
          submit={data.directoryPublic ? "전사 공개 끄기" : "전사 공개 켜기"}
        >
          <input type="hidden" name="value" value={data.directoryPublic ? "off" : "on"} />
        </ActionForm>
      </section>
    </main>
  );
}
