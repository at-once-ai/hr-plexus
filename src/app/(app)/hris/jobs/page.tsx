import { getDb } from "@/db/client";
import { hasPermission, withSession } from "@/modules/auth";
import {
  COMPETENCY_CATEGORY_LABELS,
  JD_INTERVIEW_QUESTIONNAIRE,
  JD_WRITING_GUIDE,
  JOB_PROFILE_STATUS_BADGE,
  JOB_PROFILE_STATUS_LABELS,
  listCompetencies,
  listJobCodes,
  listJobProfiles,
} from "@/modules/hris";
import { requireSession } from "../../../session";
import {
  CreateCompetencyForm,
  JobProfileStatusButtons,
  SaveJobProfileForm,
  ToggleCompetencyButton,
} from "./forms";

export const dynamic = "force-dynamic";

export default async function HrisJobsPage() {
  const session = await requireSession();
  const result = await withSession(getDb(), session, async (tx) => {
    try {
      const isHrAll = await hasPermission(tx, "hr.all");
      const [competencies, jobCodes, profiles] = await Promise.all([
        listCompetencies(tx, isHrAll),
        listJobCodes(tx),
        listJobProfiles(tx),
      ]);
      return { ok: true as const, isHrAll, competencies, jobCodes, profiles };
    } catch {
      return { ok: false as const };
    }
  });

  if (!result.ok) {
    return (
      <p className="alert">
        직무·역량 정보를 조회할 수 없습니다. HRIS 구독 상태와 권한을 확인해 주세요.
      </p>
    );
  }

  const { isHrAll, competencies, jobCodes, profiles } = result;
  const activeCompetencies = competencies.filter((c) => c.active);

  return (
    <>
      <section className="panel" aria-labelledby="jd-list-heading">
        <h2 id="jd-list-heading">직무기술서(JD) 목록 ({profiles.length}건)</h2>
        <p className="muted">
          Core HR 직무 코드와 1:1로 연결된 직무기술서입니다. 게시된 직무기술서는 향후 ATS 채용공고
          설계·성과관리·LMS 역량 진단의 공통 기준으로 활용됩니다.
        </p>
        {profiles.length === 0 ? (
          <p className="empty">아직 등록된 직무기술서가 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>직무 (코드)</th>
                  <th>직군</th>
                  <th>요약 · 필요 역량</th>
                  <th>상태</th>
                  {isHrAll ? <th>관리</th> : null}
                </tr>
              </thead>
              <tbody>
                {profiles.map(({ profile, jobCode, jobName, competencies: linked }) => (
                  <tr key={profile.id}>
                    <td className="nowrap">
                      <strong>{jobName}</strong> ({jobCode})
                    </td>
                    <td className="nowrap">{profile.jobFamily}</td>
                    <td>
                      <p>{profile.summary}</p>
                      {linked.length > 0 ? (
                        <p className="muted">
                          필요 역량:{" "}
                          {linked.map((c) => `${c.name}(Lv.${c.requiredLevel})`).join(" · ")}
                        </p>
                      ) : null}
                      {profile.responsibilities.length > 0 ||
                      profile.requirements.length > 0 ||
                      profile.preferred.length > 0 ? (
                        <details>
                          <summary>역할·책임 / 자격요건 / 우대사항 보기</summary>
                          {profile.responsibilities.length > 0 ? (
                            <>
                              <strong>주요 역할·책임</strong>
                              <ul className="summary">
                                {profile.responsibilities.map((item) => (
                                  <li key={item}>{item}</li>
                                ))}
                              </ul>
                            </>
                          ) : null}
                          {profile.requirements.length > 0 ? (
                            <>
                              <strong>필수 자격요건</strong>
                              <ul className="summary">
                                {profile.requirements.map((item) => (
                                  <li key={item}>{item}</li>
                                ))}
                              </ul>
                            </>
                          ) : null}
                          {profile.preferred.length > 0 ? (
                            <>
                              <strong>우대사항</strong>
                              <ul className="summary">
                                {profile.preferred.map((item) => (
                                  <li key={item}>{item}</li>
                                ))}
                              </ul>
                            </>
                          ) : null}
                        </details>
                      ) : null}
                    </td>
                    <td className="nowrap">
                      <span className={JOB_PROFILE_STATUS_BADGE[profile.status]}>
                        {JOB_PROFILE_STATUS_LABELS[profile.status]}
                      </span>
                    </td>
                    {isHrAll ? (
                      <td className="nowrap">
                        <JobProfileStatusButtons
                          jobProfileId={profile.id}
                          status={profile.status}
                        />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="comp-dict-heading">
        <h2 id="comp-dict-heading">역량 사전 ({competencies.length}건)</h2>
        {competencies.length === 0 ? (
          <p className="empty">아직 등록된 역량이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>구분</th>
                  <th>코드</th>
                  <th>이름</th>
                  <th>설명</th>
                  <th>상태</th>
                  {isHrAll ? <th>관리</th> : null}
                </tr>
              </thead>
              <tbody>
                {competencies.map((c) => (
                  <tr key={c.id}>
                    <td className="nowrap">
                      <span className="badge">{COMPETENCY_CATEGORY_LABELS[c.category]}</span>
                    </td>
                    <td className="nowrap">{c.code}</td>
                    <td className="nowrap">
                      <strong>{c.name}</strong>
                    </td>
                    <td>{c.description}</td>
                    <td className="nowrap">
                      <span className={c.active ? "badge success" : "badge"}>
                        {c.active ? "사용 중" : "중지"}
                      </span>
                    </td>
                    {isHrAll ? (
                      <td className="nowrap">
                        <ToggleCompetencyButton competencyId={c.id} active={c.active} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {isHrAll ? (
        <>
          <section className="panel" aria-labelledby="jd-create-heading">
            <h2 id="jd-create-heading">직무기술서 작성 · 수정 (전사 HR)</h2>
            <SaveJobProfileForm jobCodes={jobCodes} competencies={activeCompetencies} />
          </section>

          <section className="panel" aria-labelledby="comp-create-heading">
            <h2 id="comp-create-heading">역량 사전 등록 (전사 HR)</h2>
            <CreateCompetencyForm />
          </section>
        </>
      ) : null}

      <section className="panel" aria-labelledby="jd-guide-heading">
        <h2 id="jd-guide-heading">직무기술서 작성 가이드 · 직무 담당자 질문지</h2>
        <ol className="steps">
          {JD_WRITING_GUIDE.map((g) => (
            <li key={g.step}>
              <strong>{g.step}</strong> — <span className="muted">{g.tip}</span>
            </li>
          ))}
        </ol>
        <h3>현업 직무 담당자 인터뷰 질문지</h3>
        <ul className="summary">
          {JD_INTERVIEW_QUESTIONNAIRE.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ul>
      </section>
    </>
  );
}
