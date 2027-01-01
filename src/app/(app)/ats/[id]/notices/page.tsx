import Link from "next/link";
import { noticeDesk, postingHead } from "@/modules/ats";
import { isResultNotice, NOTICE_KINDS, type NoticeKind } from "@/modules/ats/client";
import { formatAt, loadShell } from "../../../shell";
import { DirectNoticeForm, NoticeForm } from "../../notice-forms";
import { PostingHead } from "../../posting-head";
import { AtsUnavailable } from "../../unavailable";
import { loadAts } from "../../view";

const STATUS = {
  sent: { label: "보냄", badge: "badge success" },
  mocked: { label: "시험용 처리(나가지 않음)", badge: "badge" },
  failed: { label: "실패", badge: "badge danger" },
  sending: { label: "보내는 중", badge: "badge" },
  direct: { label: "직접 알림", badge: "badge success" },
  unknown: { label: "결과를 모름", badge: "badge warning" },
} as const;

export default async function NoticesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ kind?: string | string[] }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const result = await loadAts(async (tx) => ({
    head: await postingHead(tx, id),
    desk: await noticeDesk(tx, id, typeof query.kind === "string" ? query.kind : ""),
  }));
  if (!result.ok) return <AtsUnavailable message={result.message} />;
  const { head, desk } = result.value;
  const { timezone } = await loadShell();
  const at = (value: Date) => formatAt(value, timezone).slice(0, 16);
  const people = desk.people.map(({ lastAt, ...p }) => ({
    ...p,
    last: lastAt ? at(lastAt) : null,
  }));
  const count = (kind: NoticeKind) =>
    isResultNotice(kind) ? desk.counts[kind as "passed" | "rejected"] : desk.counts.open;
  return (
    <>
      <PostingHead head={head} tab="notices" />
      <p className="muted">
        단계를 옮겨도 메일은 저절로 나가지 않습니다. 여기서 받는 사람과 글을 확인하고 보냅니다. 회사
        공통 글은 <Link href="/ats/settings#notices-heading">채용 설정</Link>에서 정합니다.
      </p>
      <p className="alert warning">시험 단계입니다. 보내기를 눌러도 실제 메일은 나가지 않습니다.</p>
      <nav className="button-row" aria-label="안내 종류">
        {(Object.keys(NOTICE_KINDS) as NoticeKind[]).map((kind) => (
          <Link
            key={kind}
            className={kind === desk.kind ? "btn" : "btn secondary"}
            href={`/ats/${id}/notices?kind=${kind}`}
            prefetch={false}
            aria-current={kind === desk.kind ? "page" : undefined}
          >
            {NOTICE_KINDS[kind]} {count(kind)}명
          </Link>
        ))}
      </nav>
      <section className="panel" aria-labelledby="send-heading">
        <h2 id="send-heading">{NOTICE_KINDS[desk.kind]} 보내기</h2>
        {desk.people.length === 0 ? (
          <p className="empty">
            {isResultNotice(desk.kind)
              ? `${desk.kind === "passed" ? "합격" : "불합격"}으로 정한 지원자가 없습니다. 지원자 탭에서 결과를 먼저 정해 주세요.`
              : "결과를 기다리는 지원자가 없습니다."}
          </p>
        ) : (
          <NoticeForm
            key={desk.kind}
            postingId={id}
            kind={desk.kind}
            company={desk.company}
            title={desk.title}
            template={desk.template}
            hidden={desk.hidden}
            people={people}
          />
        )}
      </section>
      {isResultNotice(desk.kind) && people.length > 0 ? (
        <section className="panel" aria-labelledby="direct-heading">
          <h2 id="direct-heading">메일 대신 직접 알렸다면</h2>
          <p className="muted">
            메일이 닿지 않아 전화 등으로 결과를 알린 지원자를 기록합니다. 메일은 나가지 않습니다.
          </p>
          <DirectNoticeForm
            key={desk.kind}
            postingId={id}
            kind={desk.kind}
            people={people}
            hidden={desk.hidden}
          />
        </section>
      ) : null}
      <section className="panel" aria-labelledby="sent-heading">
        <h2 id="sent-heading">보낸 기록</h2>
        {desk.history.length === 0 ? (
          <p className="empty">보낸 안내가 없습니다.</p>
        ) : (
          <>
            <ul className="summary">
              {desk.history.map((h) => (
                <li key={h.id}>
                  <strong>{h.name}</strong> {NOTICE_KINDS[h.kind]}{" "}
                  <span className={STATUS[h.status].badge}>{STATUS[h.status].label}</span>{" "}
                  <span className="muted">{at(h.at)}</span>
                  <details>
                    <summary>{h.status === "direct" ? "알린 방법 보기" : "보낸 글 보기"}</summary>
                    <p>
                      <strong>{h.subject}</strong>
                    </p>
                    <p className="helpdesk-text">{h.body}</p>
                  </details>
                </li>
              ))}
            </ul>
            <p className="field-help">최근 100건까지 보입니다.</p>
          </>
        )}
      </section>
    </>
  );
}
