import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { createCode } from "@/modules/core-hr";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  createCompetency,
  listCompetencies,
  listJobCodes,
  listJobProfiles,
  saveJobProfile,
  setJobProfileStatus,
  toggleCompetency,
} from "./jobs-service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;
let jobBackendId: string;
let gradeCodeId: string;

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    async (tx) => {
      await startSubscription(tx, {
        module: "hris",
        startDate: "2026-10-01",
        basis: "hris-jobs-test",
      });
      jobBackendId = await createCode(tx, {
        kind: "job",
        code: "JOB-BE",
        name: "백엔드 엔지니어",
      });
      gradeCodeId = c.codes.staff;
    },
    { today: "2026-10-01" },
  );
});

afterAll(async () => {
  await t?.client.close();
});

describe("2-2a 직무·역량 체계(PRD 5.1, v1.30.92 J1~J6)", () => {
  it("미구독 고객사와 시스템 관리자는 직무·역량 조회가 차단된다", async () => {
    await expect(other.as("hrAll", (tx) => listCompetencies(tx))).rejects.toThrow(/구독/);
    await expect(c.as("admin", (tx) => listCompetencies(tx))).rejects.toThrow(/권한/);
    await expect(c.as("admin", (tx) => listJobProfiles(tx))).rejects.toThrow(/권한/);
  });

  it("전사 HR만 역량 사전·직무기술서를 작성·수정·게시할 수 있고, 일반 구성원은 게시된 JD만 열람한다", async () => {
    // 지정 범위 HR은 역량 사전 등록 불가
    await expect(
      c.as("hrSales", (tx) =>
        createCompetency(tx, {
          code: "DENIED",
          name: "범위 HR 불가",
          category: "core",
          description: "차단되어야 함",
        }),
      ),
    ).rejects.toThrow(/전사 범위 HR/);

    const compCore = await c.as("hrAll", (tx) =>
      createCompetency(tx, {
        code: "PROB-SOLVE",
        name: "문제 해결",
        category: "core",
        description: "복잡한 이슈를 구조화하고 근본 원인을 해결하는 역량",
        levelGuide: { "1": "지시된 이슈 파악", "3": "복합 원인 독립 해결" },
      }),
    );
    const compJob = await c.as("hrAll", (tx) =>
      createCompetency(tx, {
        code: "DB-DESIGN",
        name: "데이터 모델링",
        category: "job",
        description: "확장성과 무결성을 갖춘 RDB 스키마 설계 역량",
      }),
    );
    const compPaused = await c.as("hrAll", (tx) =>
      createCompetency(tx, {
        code: "LEGACY",
        name: "중지 역량",
        category: "job",
        description: "중지 테스트용 역량",
      }),
    );
    await c.as("hrAll", (tx) => toggleCompetency(tx, compPaused.id, false));

    // 직무 코드 목록 확인
    const jobCodes = await c.as("hrAll", (tx) => listJobCodes(tx));
    expect(jobCodes.some((j) => j.id === jobBackendId)).toBe(true);

    // 비직무 코드(직급 grade)로 직무기술서 생성 시 서비스 + DB 트리거 모두 차단
    await expect(
      c.as("hrAll", (tx) =>
        saveJobProfile(tx, {
          jobCodeId: gradeCodeId,
          jobFamily: "개발",
          summary: "잘못된 코드",
          responsibilities: ["개발"],
          requirements: ["경력"],
          preferred: [],
        }),
      ),
    ).rejects.toThrow(/직무 코드/);

    // 직접 SQL로 비직무 코드 삽입 시에도 DB 트리거(23514) 차단 확인
    await expect(
      c.as("hrAll", (tx) =>
        tx.execute(sql`
          insert into public.hris_job_profiles (job_code_id, job_family, summary)
          values (${gradeCodeId}::uuid, '개발', '직접 SQL 우회')
        `),
      ),
    ).rejects.toThrow();

    // 정상 초안 저장(다중 줄 요약 포함) + 필요 역량 2건 연결
    const profile = await c.as("hrAll", (tx) =>
      saveJobProfile(tx, {
        jobCodeId: jobBackendId,
        jobFamily: "엔지니어링",
        summary:
          "안정적이고 확장 가능한 HR 플랫폼 백엔드 API를 설계합니다.\n데이터 계층 보안을 책임집니다.",
        responsibilities: ["핵심 도메인 API 설계", "PostgreSQL RLS 보안 아키텍처 유지"],
        requirements: ["TypeScript 및 RDB 실무 3년 이상"],
        preferred: ["SaaS 멀티테넌트 경험"],
        competencies: [
          { competencyId: compCore.id, requiredLevel: 3, required: true },
          { competencyId: compJob.id, requiredLevel: 4, required: true, note: "RLS 필수" },
        ],
      }),
    );
    expect(profile.status).toBe("draft");

    // 초안 상태: 전사 HR(hrAll)만 열람 가능, 지정 범위 HR(hrSales)·구성원(a1)·경영진(exec)은 RLS로 비노출
    const hrAllDrafts = await c.as("hrAll", (tx) => listJobProfiles(tx));
    expect(hrAllDrafts.some((p) => p.profile.id === profile.id)).toBe(true);
    const hrSalesDrafts = await c.as("hrSales", (tx) => listJobProfiles(tx));
    expect(hrSalesDrafts.some((p) => p.profile.id === profile.id)).toBe(false);
    const memberBefore = await c.as("a1", (tx) => listJobProfiles(tx));
    expect(memberBefore.some((p) => p.profile.id === profile.id)).toBe(false);
    const execBefore = await c.as("exec", (tx) => listJobProfiles(tx));
    expect(execBefore.some((p) => p.profile.id === profile.id)).toBe(false);

    // 지정 범위 HR(hrSales)의 상태 변경·역량 토글 차단
    await expect(
      c.as("hrSales", (tx) => setJobProfileStatus(tx, profile.id, "published")),
    ).rejects.toThrow(/전사 범위 HR/);
    await expect(c.as("hrSales", (tx) => toggleCompetency(tx, compCore.id, false))).rejects.toThrow(
      /전사 범위 HR/,
    );

    // 게시(published) 전환 후 지정 범위 HR·일반 구성원·경영진 모두 열람 가능 + 연결 역량 2건 표시
    await c.as("hrAll", (tx) => setJobProfileStatus(tx, profile.id, "published"));
    const memberAfter = await c.as("a1", (tx) => listJobProfiles(tx));
    const found = memberAfter.find((p) => p.profile.id === profile.id);
    expect(found).toBeDefined();
    expect(found?.competencies).toHaveLength(2);
    expect(found?.jobCode).toBe("JOB-BE");
    const hrSalesAfter = await c.as("hrSales", (tx) => listJobProfiles(tx));
    expect(hrSalesAfter.some((p) => p.profile.id === profile.id)).toBe(true);

    // 보관(archived) 전환 후 전사 HR만 열람 가능, 지정 범위 HR·구성원은 다시 비노출
    await c.as("hrAll", (tx) => setJobProfileStatus(tx, profile.id, "archived"));
    expect(
      (await c.as("hrAll", (tx) => listJobProfiles(tx))).some((p) => p.profile.id === profile.id),
    ).toBe(true);
    expect(
      (await c.as("hrSales", (tx) => listJobProfiles(tx))).some((p) => p.profile.id === profile.id),
    ).toBe(false);
    expect(
      (await c.as("a1", (tx) => listJobProfiles(tx))).some((p) => p.profile.id === profile.id),
    ).toBe(false);

    // 감사 로그 기록 확인
    const logs = await c.run((tx) =>
      tx
        .select({ action: auditLogs.action })
        .from(auditLogs)
        .where(eq(auditLogs.targetType, "hris_job_profile")),
    );
    const actions = logs.map((l) => l.action);
    expect(actions).toContain("hris.job_profile.save");
    expect(actions).toContain("hris.job_profile.status");

    // 타 고객사는 0건 격리
    const crossRows = await other.run((tx) =>
      tx.execute(sql`select * from public.hris_job_profiles`),
    );
    expect(crossRows.rows).toHaveLength(0);
  });
});
