import {
  atsAccess,
  listTemplates,
  noticeTemplates,
  readBrand,
  retentionSetting,
} from "@/modules/ats";
import { retentionText } from "@/modules/ats/client";
import { getTenant } from "@/modules/core-hr";
import { formatAt, loadShell } from "../../shell";
import { CareerForm, RetentionForm } from "../forms";
import { BrandForm } from "../looks-form";
import { NoticeTemplateForm } from "../notice-forms";
import { DeleteTemplateForm } from "../plan-form";
import { loadAts } from "../view";

export default async function AtsSettingsPage() {
  const result = await loadAts(async (tx) => ({
    ...(await retentionSetting(tx)),
    brand: await readBrand(tx),
    company: (await getTenant(tx)).name,
    notices: await noticeTemplates(tx),
    // 서식은 HR 담당자에게만 보인다.
    templates: (await atsAccess(tx)).canWrite ? await listTemplates(tx) : null,
  }));
  if (!result.ok) return <p className="alert">{result.message}</p>;
  const { days, version, canEdit, career, templates, brand, company, notices } = result.value;
  const { timezone } = await loadShell();
  return (
    <>
      <section className="panel" aria-labelledby="career-heading">
        <h2 id="career-heading">
          채용 페이지{" "}
          <span className={career.open ? "badge success" : "badge"}>
            {career.open ? "열림" : "닫힘"}
          </span>
        </h2>
        <p>
          게시한 공고를 회사 밖에서 보고 지원하는 페이지입니다. 접수 마감일이 지난 공고는 자동으로
          보이지 않습니다.
        </p>
        {career.open ? (
          <p>
            <a href={`/careers/${career.slug}`} target="_blank" rel="noreferrer">
              채용 페이지 열기(새 창)
            </a>
          </p>
        ) : null}
        <p className="alert warning">
          시험 단계입니다. 자동 삭제 기능과 법무 확인이 끝나기 전에는 실제 지원자에게 알리지 마세요.
        </p>
        {!career.available ? (
          <p className="field-help">이 환경에서는 아직 채용 페이지를 열 수 없습니다.</p>
        ) : canEdit ? (
          <CareerForm key={version} slug={career.slug} open={career.open} version={version} />
        ) : (
          <p className="field-help">전사 범위 HR 담당자만 바꿀 수 있습니다.</p>
        )}
      </section>
      <section className="panel" aria-labelledby="brand-heading">
        <h2 id="brand-heading">회사 꾸미기</h2>
        <p className="muted">
          로고, 회사 색, 회사 소개, 복지를 한 번 정하면 모든 공고에 함께 쓰입니다. 대표 이미지는
          공고의 "공고 꾸미기"에서 정합니다.
        </p>
        {canEdit ? (
          <BrandForm
            company={company}
            color={brand.color}
            intro={brand.intro}
            benefits={brand.benefits}
            logo={brand.hasLogo ? `/api/ats/picture?kind=logo&v=${brand.version}` : null}
            version={brand.version}
          />
        ) : (
          <p className="field-help">전사 범위 HR 담당자만 바꿀 수 있습니다.</p>
        )}
      </section>
      {canEdit ? (
        <section className="panel" aria-labelledby="notices-heading">
          <h2 id="notices-heading">지원자 안내 메일 글</h2>
          <p className="muted">
            모든 공고의 안내 메일이 이 글로 시작합니다. 보내기 직전에도 고칠 수 있습니다.
          </p>
          {notices.map((x) => (
            <NoticeTemplateForm key={`${x.kind}:${x.version}`} {...x} />
          ))}
        </section>
      ) : null}
      <section className="panel" aria-labelledby="retention-heading">
        <h2 id="retention-heading">지원자 정보 보관 기간</h2>
        <p>
          지금은 채용 여부를 확정한 날부터 <strong>{retentionText(days)}</strong> 동안 보관합니다.
          채용 여부를 확정하기 전에는 지원서를 지우지 않습니다.
        </p>
        <p className="muted">
          바꾸면 앞으로 게시하는 공고부터 적용됩니다. 이미 게시한 공고는 게시할 때 정한 기간을
          그대로 지킵니다. 기간이 지나면 자동으로 지우는 기능은 아직 없으며, 실제 지원을 받기 전에
          만듭니다.
        </p>
        {canEdit ? (
          <RetentionForm key={version} days={days} version={version} />
        ) : (
          <p className="field-help">전사 범위 HR 담당자만 바꿀 수 있습니다.</p>
        )}
      </section>
      {templates ? (
        <section className="panel" aria-labelledby="templates-heading">
          <h2 id="templates-heading">다음 공고에서 쓸 평가표</h2>
          <p className="muted">
            공고의 면접 준비에서 저장하고 가져옵니다. 지우거나 바꿔도 이미 가져온 공고는 바뀌지
            않습니다.
          </p>
          {templates.length === 0 ? (
            <p className="empty">저장한 평가표가 없습니다.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>평가표</th>
                    <th>면접</th>
                    <th>평가 항목</th>
                    <th>마지막 저장</th>
                    <th>지우기</th>
                  </tr>
                </thead>
                <tbody>
                  {templates.map((x) => (
                    <tr key={x.id}>
                      <td>{x.name}</td>
                      <td>{x.rounds.join(" → ")}</td>
                      <td>{x.items.map((item) => item.name).join(", ")}</td>
                      <td className="nowrap">{formatAt(x.updatedAt, timezone).slice(0, 16)}</td>
                      <td>
                        {x.canEdit ? (
                          <DeleteTemplateForm id={x.id} name={x.name} />
                        ) : (
                          <span className="muted">만든 사람과 전사 HR만</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </>
  );
}
