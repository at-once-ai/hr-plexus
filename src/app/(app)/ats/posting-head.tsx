import Link from "next/link";
import type { postingHead } from "@/modules/ats";
import { EMPLOYMENT_TYPES, POSTING_STATUS } from "@/modules/ats/client";
import { formatAt, loadShell } from "../shell";

export type Head = Awaited<ReturnType<typeof postingHead>>;
type Tab =
  "applicants" | "schedule" | "stages" | "interview" | "notices" | "looks" | "content" | "history";

// 공고 화면 공통 머리와 탭(W1). 쓸 수 없는 탭은 만들지 않는다.
export async function PostingHead({ head: p, tab }: { head: Head; tab: Tab }) {
  const { timezone } = await loadShell();
  const base = `/ats/${p.id}`;
  const tabs: { key: Tab; href: string; label: string }[] = [
    ...(p.canWrite && p.status !== "draft"
      ? [
          {
            key: "applicants" as const,
            href: `${base}/applicants`,
            label: `지원자 ${p.received}`,
          },
          { key: "notices" as const, href: `${base}/notices`, label: "안내 메일" },
        ]
      : []),
    ...(p.canWrite && p.status !== "ended"
      ? [
          { key: "stages" as const, href: `${base}/stages`, label: "전형 단계" },
          { key: "interview" as const, href: `${base}/interview`, label: "면접 준비" },
          ...(p.status === "draft"
            ? []
            : [{ key: "schedule" as const, href: `${base}/schedule`, label: "면접 시간" }]),
        ]
      : []),
    ...(p.canWrite && (p.status === "draft" || p.status === "published")
      ? [{ key: "looks" as const, href: `${base}/looks`, label: "공고 꾸미기" }]
      : []),
    { key: "content", href: base, label: "공고 내용" },
    ...(p.status !== "draft"
      ? [{ key: "history" as const, href: `${base}/history`, label: "변경 이력" }]
      : []),
  ];
  const facts = [
    p.orgName,
    p.jobName,
    EMPLOYMENT_TYPES[p.employmentType],
    `모집 ${p.headcount}명`,
    p.publishedAt ? `${formatAt(p.publishedAt, timezone).slice(0, 10)} 게시` : null,
    p.closesOn ? `${p.closesOn} 마감` : "채용할 때까지",
    p.canWrite || p.status === "draft" ? null : `접수 ${p.received}명`,
  ].filter(Boolean);
  return (
    <>
      <p className="back">
        <Link href="/ats">← 공고 목록</Link>
      </p>
      <div className="posting-head">
        <div>
          <h1>
            {p.title}{" "}
            <span className={POSTING_STATUS[p.status].badge}>{POSTING_STATUS[p.status].label}</span>
            {p.overdue ? <span className="badge warning">마감일 지남</span> : null}
          </h1>
          <p className="muted">{facts.join(" · ")}</p>
        </div>
        <div className="button-row">
          {p.status === "published" && p.career.open ? (
            <a
              className="btn secondary"
              href={`/careers/${p.career.slug}`}
              target="_blank"
              rel="noreferrer"
            >
              채용 페이지 보기(새 창)
            </a>
          ) : null}
          {p.canWrite && (p.status === "draft" || p.status === "published") ? (
            <Link className="btn secondary" href={`${base}/edit`}>
              공고 고치기
            </Link>
          ) : null}
        </div>
      </div>
      <nav className="workspace-tabs" aria-label="공고 메뉴">
        {tabs.map((x) => (
          <Link
            key={x.key}
            href={x.href}
            prefetch={false}
            aria-current={x.key === tab ? "page" : undefined}
          >
            {x.label}
          </Link>
        ))}
      </nav>
    </>
  );
}

// 지금 할 일(W2). 건수가 있는 것만 보인다.
export function PostingTodo({ head }: { head: Head }) {
  if (!head.todo) return null;
  const t = head.todo;
  const base = `/ats/${head.id}`;
  const list = [
    { n: t.unread, label: "읽지 않은 지원서", href: `${base}/applicants?unread=1` },
    { n: t.unassigned, label: "면접관이 없는 지원자", href: `${base}/interview#status` },
    {
      n: t.changes,
      unit: "건",
      label: "확인할 면접관·평가 항목 변경",
      href: `${base}/interview#changes`,
    },
    { n: t.away, label: "확인이 필요한 면접관", href: `${base}/interview#staff` },
    { n: t.waiting, label: "평가를 기다리는 지원자", href: `${base}/interview#status` },
    { n: t.evaluated, label: "평가가 모두 들어온 지원자", href: `${base}/interview#status` },
    {
      n: t.untoldPassed,
      label: "합격을 알리지 않은 지원자",
      href: `${base}/notices?kind=passed`,
    },
    {
      n: t.untoldRejected,
      label: "불합격을 알리지 않은 지원자",
      href: `${base}/notices?kind=rejected`,
    },
    { n: t.decide, label: "결과를 정할 지원자", href: `${base}/applicants?stage=${t.decideStage}` },
  ].filter((x) => x.n > 0);
  return (
    <section className="todo-section" aria-labelledby="todo-heading">
      <h2 id="todo-heading" className="visually-hidden">
        지금 할 일
      </h2>
      {list.length === 0 && !t.planMissing ? (
        <p className="muted">지금 처리할 일이 없습니다.</p>
      ) : (
        <ul className="todo">
          {list.map((x) => (
            <li key={x.label}>
              <Link href={x.href} prefetch={false}>
                <strong>
                  {x.n}
                  {x.unit ?? "명"}
                </strong>{" "}
                {x.label}
              </Link>
            </li>
          ))}
          {t.planMissing ? (
            <li>
              <Link href={`${base}/interview`} prefetch={false}>
                평가 항목 정하기
              </Link>
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}
