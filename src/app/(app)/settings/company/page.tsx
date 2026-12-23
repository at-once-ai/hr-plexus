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
        <h2 id="directory-title">조직도 전사 공개</h2>
        <p>
          지금:{" "}
          <span className={`badge ${data.directoryPublic ? "success" : "info"}`}>
            {data.directoryPublic ? "켜짐" : "꺼짐"}
          </span>
        </p>
        <p className="muted">
          켜짐이면 재직 중인 모든 구성원이 조직도와 이름·소속·직위·직책을 봅니다. 꺼짐이면 각자 권한
          범위 안에서만 봅니다. 직급·고용형태·입사일·재직 상태·발령 이력은 어느 경우든 범위 안에서만
          보입니다. 바꾸면 바로 적용됩니다.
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
