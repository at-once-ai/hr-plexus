"use client";

import { useRouter } from "next/navigation";
import { type ChangeEvent, type FormEvent, Fragment, useRef, useState } from "react";
import {
  APPLY_LIMITS,
  type ApplicationForm,
  CAREER_YEARS,
  FILES,
  FORM_FIELDS,
  GRADUATIONS,
  LAST_DEGREES,
  LINK_DAYS,
  NOTICE_VERSION,
  retentionText,
} from "@/modules/ats/client";
import { ApiFailure, postJson, useHeadingFocus, useLeaveWarning } from "../../../(app)/client-task";

type Uploaded = { name: string; pages: number; omitted: string[] };
type Sent = {
  email: string;
  files: Uploaded[];
  delivered: boolean;
  left: number;
  testPath: string | null;
  // 앞서 낸 응답을 받지 못해 다시 냈더니 이미 접수돼 있던 경우
  earlier?: boolean;
};

const LOST = "연결이 끊겨 결과를 확인하지 못했습니다. 쓴 내용은 그대로 있으니 다시 내 주세요.";
const call = <T,>(operation: string, input: object) =>
  postJson<T>(`/api/careers/${operation}`, input, LOST);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function newTicket() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function upload(slug: string, ticket: string, no: number, file: File): Promise<Uploaded> {
  const body = new FormData();
  body.set("file", file);
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    let data: { error?: string; result?: Uploaded };
    try {
      response = await fetch("/api/careers/file", {
        method: "POST",
        cache: "no-store",
        headers: {
          "X-Career-Slug": slug,
          "X-Career-Ticket": ticket,
          "X-Career-File": String(no),
        },
        body,
      });
      data = await response.json();
    } catch {
      throw new Error(LOST);
    }
    if (response.ok && data.result) return data.result;
    // 다른 지원자의 파일을 바꾸는 중이면 잠시 기다렸다가 다시 올린다.
    if (response.status !== 503 || attempt === 6) {
      throw new ApiFailure(
        data.error ?? "첨부 파일을 올리지 못했습니다. 다시 내 주세요.",
        response.status,
      );
    }
    await wait(attempt * 4000);
  }
}

const TEXT_FIELDS = ["career", "education", "coverLetter"] as const;
const required = (use: string) => (use === "required" ? "" : "(선택)");

// 답은 순번이 아니라 질문 문구에 묶는다. 작성하는 동안 질문이 바뀌거나 자리를 옮겨도 다른 질문에 붙지 않는다.
function questionKeys(form: ApplicationForm) {
  const seen = new Map<string, number>();
  return form.questions.map((q) => {
    const n = (seen.get(q.label) ?? 0) + 1;
    seen.set(q.label, n);
    return `${n}:${q.label}`;
  });
}

export function ApplyForm({
  slug,
  company,
  posting,
  form,
  retentionDays,
}: {
  slug: string;
  company: string;
  posting: { id: string; version: number };
  form: ApplicationForm;
  retentionDays: number;
}) {
  const router = useRouter();
  const ticket = useRef("");
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const keys = questionKeys(form);
  const [firstKeys] = useState(keys);
  const heading = useHeadingFocus(sent !== null);
  const [editing, setEditing] = useState(false);
  const formHeading = useHeadingFocus(editing);
  const bind = (key: string) => ({
    value: values[key] ?? "",
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      const { value } = event.target;
      setValues((now) => ({ ...now, [key]: value }));
    },
  });
  // 경력이 없거나 고등학교 졸업 전이면 내용을 비워 둘 수 있다. 서버가 같은 규칙으로 다시 확인한다.
  const must = (key: (typeof TEXT_FIELDS)[number]) =>
    form[key] === "required" &&
    !(key === "career" && values["pick:careerYears"] === "new") &&
    !(key === "education" && values["pick:degree"] === "none");
  const picker = (name: string, label: string, options: Record<string, string>, use: string) => (
    <label className={name === "graduation" ? undefined : "row-start"}>
      {label}
      {required(use)}
      <select name={name} required={use === "required"} {...bind(`pick:${name}`)}>
        <option value="">골라 주세요</option>
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  // 공고에서 빠진 항목에 쓴 글. 지우지 않고 보여 줘 옮겨 쓸 수 있게 한다(B9).
  const shown = new Set([
    ...TEXT_FIELDS.filter((key) => form[key] !== "off").map((key) => `field:${key}`),
    ...keys.map((key) => `q:${key}`),
  ]);
  const left = Object.entries(values).filter(
    ([key, value]) => !shown.has(key) && !key.startsWith("pick:") && value.trim(),
  );
  useLeaveWarning(dirty && sent === null);

  const work = async (fn: () => Promise<void>) => {
    if (step) return;
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : LOST);
      // 공고가 바뀌었으면 위의 공고 내용만 새로 받는다. 쓴 내용은 남는다.
      if (e instanceof ApiFailure && e.status === 409) router.refresh();
      // 이 지원서로는 더 낼 수 없다. 쓴 내용을 둔 채 새 지원서로 다시 낸다.
      if (e instanceof ApiFailure && e.status === 410) {
        ticket.current = "";
        if (sent) setEditing(true);
        setSent(null);
      }
    } finally {
      setStep("");
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (key: string) => String(data.get(key) ?? "");
    const files = data.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
    void work(async () => {
      if (files.length > FILES.max) {
        throw new Error(`첨부 파일은 ${FILES.max}개까지 올릴 수 있습니다.`);
      }
      const big = files.find((f) => f.size > FILES.mb * 1024 * 1024);
      if (big) throw new Error(`${big.name}: 파일 하나에 ${FILES.mb}MB까지 올릴 수 있습니다.`);
      ticket.current ||= newTicket();
      const email = text("email");
      setStep("지원서를 저장하고 있습니다.");
      const saved = await call<{ received: boolean; left: number }>("apply", {
        slug,
        postingId: posting.id,
        version: posting.version,
        ticket: ticket.current,
        consent: data.get("consent") === "on",
        notice: NOTICE_VERSION,
        application: {
          name: text("name"),
          email,
          phone: text("phone"),
          career: text("career"),
          education: text("education"),
          coverLetter: text("coverLetter"),
          careerYears: text("careerYears"),
          degree: text("degree"),
          graduation: text("graduation"),
          answers: form.questions.map((_, i) => text(`answer${i}`)),
        },
      });
      if (saved.received) {
        setEditing(false);
        setSent({
          email,
          files: [],
          delivered: true,
          left: saved.left,
          testPath: null,
          earlier: true,
        });
        return;
      }
      const done: Uploaded[] = [];
      for (const [i, file] of files.entries()) {
        setStep(`첨부 파일을 올리고 있습니다(${i + 1}/${files.length}). 창을 닫지 마세요.`);
        done.push(await upload(slug, ticket.current, i + 1, file));
      }
      setStep("지원서를 접수하고 있습니다.");
      const result = await call<Omit<Sent, "email" | "files">>("finish", {
        slug,
        ticket: ticket.current,
        email,
        files: files.length,
      });
      setEditing(false);
      setSent({ ...result, email, files: done });
    });
  };

  const resend = () =>
    void work(async () => {
      if (!sent) return;
      setStep("확인 메일을 다시 보내고 있습니다.");
      const result = await call<Omit<Sent, "email" | "files">>("finish", {
        slug,
        ticket: ticket.current,
        email: sent.email,
        files: sent.files.length,
      });
      setSent({ ...sent, ...result, earlier: false });
    });

  const notice = (
    <>
      {error ? (
        <p className="alert danger" role="alert">
          {error}
        </p>
      ) : null}
      <p role="status" className={step ? "alert info" : undefined}>
        {step}
      </p>
    </>
  );

  return (
    <section className="panel" id="apply" aria-labelledby="apply-heading">
      {sent ? (
        <>
          <h2 id="apply-heading" ref={heading} tabIndex={-1}>
            지원서를 접수했습니다
          </h2>
          {sent.earlier ? (
            <p>
              앞서 낸 지원서가 이미 접수되어 있습니다. 다시 내지 않아도 됩니다. 그 뒤에 고친 내용이
              있으면 아래 &quot;고쳐서 다시 내기&quot;를 눌러 새로 내 주세요.
            </p>
          ) : sent.delivered ? (
            <p>
              접수는 끝났습니다. 채용 안내를 받을 주소가 맞는지 확인하려고{" "}
              <strong>{sent.email}</strong>로 메일을 보냈습니다. {LINK_DAYS}일 안에 메일의 링크를
              열어 확인 단추를 눌러 주세요. 확인하지 않아도 접수는 그대로입니다.
            </p>
          ) : (
            <p className="alert warning" role="alert">
              접수는 됐지만 <strong>{sent.email}</strong>로 확인 메일을 보내지 못했습니다. 주소가
              맞으면 메일을 다시 보내고, 틀렸으면 고쳐서 다시 내 주세요.
            </p>
          )}
          {sent.files.length > 0 ? (
            <>
              <h3>올린 첨부 파일</h3>
              <ul>
                {sent.files.map((f, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 순서가 바뀌지 않는 읽기 전용 목록
                  <li key={i}>
                    {f.name} ({f.pages}쪽)
                    {f.omitted.length > 0 ? (
                      <div className="alert warning">
                        {f.omitted.join(", ")}은(는) 담당자에게 보이지 않습니다. 필요한 내용이면
                        파일을 고쳐 다시 내 주세요.
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {sent.testPath ? (
            <p className="alert info">
              시험 환경에서는 메일이 나가지 않습니다. <a href={sent.testPath}>확인 링크 열기</a>
            </p>
          ) : null}
          {notice}
          <div className="actions">
            <button
              type="button"
              className="btn secondary"
              disabled={Boolean(step) || sent.left === 0}
              onClick={resend}
            >
              메일 다시 보내기({sent.left}번 남음)
            </button>
            <button
              type="button"
              className="btn secondary"
              disabled={Boolean(step)}
              onClick={() => {
                setError("");
                // 접수한 지원서는 바꿀 수 없어 새 지원서로 낸다.
                ticket.current = "";
                setSent(null);
                setEditing(true);
              }}
            >
              고쳐서 다시 내기
            </button>
          </div>
          <p className="field-help">
            메일을 다시 보내면 앞서 받은 링크는 쓸 수 없습니다. 고쳐서 다시 내면 새 지원서로
            접수되고, 앞서 낸 지원서도 담당자에게 함께 보입니다.
          </p>
        </>
      ) : (
        <h2 id="apply-heading" ref={formHeading} tabIndex={-1}>
          지원서
        </h2>
      )}
      {/* 고치러 돌아왔을 때 쓴 내용이 남도록 화면에서만 숨긴다 */}
      <div hidden={sent !== null}>
        <form
          method="post"
          className="form grid-form"
          onSubmit={submit}
          onChange={() => setDirty(true)}
        >
          <label>
            이름
            <input name="name" required maxLength={APPLY_LIMITS.name} autoComplete="name" />
          </label>
          <label>
            이메일
            <input
              type="email"
              name="email"
              required
              maxLength={APPLY_LIMITS.email}
              autoComplete="email"
            />
          </label>
          <label>
            휴대폰
            <input
              type="tel"
              name="phone"
              required
              maxLength={APPLY_LIMITS.phone}
              autoComplete="tel"
              placeholder="예: 010-1234-5678"
            />
          </label>
          {(
            [
              ["career", 6, "회사, 기간, 맡은 일을 적어 주세요"],
              ["education", 3, "학교와 전공을 적어 주세요"],
              ["coverLetter", 8, ""],
            ] as const
          ).map(([key, rows, placeholder]) =>
            form[key] === "off" ? null : (
              <Fragment key={key}>
                {key === "career"
                  ? picker("careerYears", "총 경력", CAREER_YEARS, form.career)
                  : null}
                {key === "education"
                  ? picker("degree", "최종 학력", LAST_DEGREES, form.education)
                  : null}
                {key === "education" && values["pick:degree"] && values["pick:degree"] !== "none"
                  ? picker("graduation", "졸업 상태", GRADUATIONS, "required")
                  : null}
                <label className="full">
                  {key === "coverLetter" ? FORM_FIELDS[key] : `${FORM_FIELDS[key]} 내용`}
                  {must(key) ? "" : "(선택)"}
                  <textarea
                    name={key}
                    {...bind(`field:${key}`)}
                    rows={rows}
                    maxLength={APPLY_LIMITS[key]}
                    required={must(key)}
                    placeholder={placeholder}
                  />
                </label>
              </Fragment>
            ),
          )}
          {form.questions.map((q, i) => (
            <label key={keys[i]} className="full" htmlFor={`answer${i}`}>
              {q.label}
              {q.required ? "" : "(선택)"}
              {firstKeys.includes(keys[i]) ? null : (
                <span>
                  <span className="badge warning">새로 생긴 질문</span>
                </span>
              )}
              {q.long ? (
                <textarea
                  id={`answer${i}`}
                  name={`answer${i}`}
                  rows={5}
                  maxLength={APPLY_LIMITS.long}
                  required={q.required}
                  {...bind(`q:${keys[i]}`)}
                />
              ) : (
                <input
                  id={`answer${i}`}
                  name={`answer${i}`}
                  maxLength={APPLY_LIMITS.short}
                  required={q.required}
                  {...bind(`q:${keys[i]}`)}
                />
              )}
            </label>
          ))}
          {left.length > 0 ? (
            <div className="alert warning full" role="status">
              <p>공고가 바뀌어 아래 글은 제출되지 않습니다. 필요하면 다른 칸에 옮겨 적어 주세요.</p>
              <dl>
                {left.map(([key, value]) => (
                  <div key={key}>
                    <dt>
                      {key.startsWith("q:")
                        ? key.slice(key.indexOf(":", 2) + 1)
                        : FORM_FIELDS[key.slice(6) as (typeof TEXT_FIELDS)[number]]}
                    </dt>
                    <dd className="helpdesk-text">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
          {form.attachments === "off" ? null : (
            <label className="full">
              {FORM_FIELDS.attachments}
              {required(form.attachments)}
              <input
                type="file"
                name="files"
                accept="application/pdf,.pdf"
                multiple
                required={form.attachments === "required"}
              />
              <span className="field-help">
                {FILES.max}개까지, 하나에 {FILES.mb}MB·{FILES.pages}쪽까지 올릴 수 있습니다. 여러
                개는 한 번에 골라 주세요. 안전을 위해 쪽마다 그림으로 바꾸어 보관하고 원본 파일은
                보관하지 않습니다.
              </span>
            </label>
          )}
          <p className="field-help full">
            사진, 주민등록번호, 나이, 성별, 가족, 재산, 건강 정보는 적거나 첨부하지 마세요.
          </p>
          <fieldset className="full">
            <legend>개인정보 수집·이용 동의</legend>
            <ul>
              <li>받는 곳: {company}</li>
              <li>쓰는 목적: 지원자 확인, 채용 심사, 채용 과정과 결과 안내</li>
              <li>
                쓰는 정보: 이름, 이메일, 휴대폰, 이 지원서에 적은 내용과 첨부 파일. 접속 주소는
                알아볼 수 없게 바꿔 접수 횟수를 세는 데만 씁니다.
              </li>
              <li>
                보관 기간: 채용 여부가 확정된 날부터 {retentionText(retentionDays)}. 첨부를 올리다
                끊기는 등 제출을 마치지 못한 지원서는 하루가 지나면 매일 정리할 때 지웁니다.
              </li>
              <li>
                처리를 맡은 곳: HR PLEXUS(채용 프로그램 운영). 회사를 대신해 보관하고 처리합니다.
              </li>
              <li>동의하지 않을 수 있습니다. 동의하지 않으면 이 화면에서 지원할 수 없습니다.</li>
            </ul>
            <label className="consent">
              <input type="checkbox" name="consent" required /> 위 내용을 읽었고 동의합니다.
            </label>
            <p className="field-help">안내 문구는 시험용이며 출시 전에 법무 확인을 받습니다.</p>
          </fieldset>
          <div className="full">
            {sent ? null : notice}
            <button type="submit" disabled={Boolean(step)}>
              {step ? "내는 중…" : "지원서 내기"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
