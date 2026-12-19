// Actions의 문서 전용 재실행에서만 검증된 전체검사 결과를 재사용한다.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const PROOF_NAME = "ci-full-proof-v1";
export const FULL_JOBS = [
  "전체 검사 실행 / PostgreSQL 전체 실행",
  "전체 검사 실행 / 코드·빌드·전체 시험 실행",
];
const full = (reason) => ({ reuse: false, reason });

export function allowedDocument(path, mode = "100644") {
  return (
    mode === "100644" &&
    (["README.md", "PRD.md", "CLAUDE.md"].includes(path) ||
      (path.startsWith("docs/") && path.endsWith(".md") && path !== "docs/migration-guide.md"))
  );
}

// ls-tree -rz의 mode/type/blob/path 전체를 해시하므로 삭제/이름/권한/심볼릭링크도 판정한다.
export function materialDigest(tree) {
  const bytes = Buffer.from(tree);
  const hash = createHash("sha256");
  let start = 0;
  for (let end = 0; end < bytes.length; end++) {
    if (bytes[end] !== 0) continue;
    const entry = bytes.subarray(start, end);
    const tab = entry.indexOf(9);
    if (tab < 0) throw new Error("Git 트리 형식을 확인할 수 없습니다.");
    const meta = entry.subarray(0, tab).toString("ascii").split(" ");
    if (meta.length !== 3 || !SHA.test(meta[2])) throw new Error("Git 객체 형식 오류");
    if (meta[1] !== "blob" || !allowedDocument(entry.subarray(tab + 1).toString("utf8"), meta[0]))
      hash.update(entry).update(Buffer.from([0]));
    start = end + 1;
  }
  if (start !== bytes.length) throw new Error("Git 트리 종료 형식 오류");
  return hash.digest("hex");
}

export function validContext(c) {
  return (
    c.eventName === "pull_request" &&
    REPO.test(c.repository) &&
    c.headRepository === c.repository &&
    Number.isSafeInteger(c.prNumber) &&
    c.prNumber > 0 &&
    [c.baseSha, c.headSha, c.sourceSha].every((sha) => SHA.test(sha)) &&
    Number.isSafeInteger(c.runId) &&
    c.runId > 0 &&
    Number.isSafeInteger(c.workflowId) &&
    c.workflowId > 0 &&
    /^[0-9a-f]{64}$/.test(c.digest)
  );
}

export function findReuse(c, io) {
  if (!validContext(c)) return full("PR 외 실행·검증할 수 없는 실행은 전체검사");
  const now = io.now ?? (() => performance.now());
  const deadline = now() + 60_000;
  const step = (fn) => {
    if (now() >= deadline) throw new Error("판정 시간예산 초과");
    const result = fn();
    if (now() >= deadline) throw new Error("판정 시간예산 초과");
    return result;
  };
  try {
    if (step(() => io.parents(c.sourceSha)).join(" ") !== `${c.baseSha} ${c.headSha}`)
      return full("현재 merge의 base/head를 확인할 수 없음");
    const listing = step(() =>
      io.api(`repos/${c.repository}/actions/artifacts?name=${PROOF_NAME}&per_page=30`),
    );
    if (!Array.isArray(listing.artifacts)) return full("증거 목록을 확인할 수 없음");
    let inspected = 0;
    for (const artifact of listing.artifacts) {
      const runId = artifact.workflow_run?.id;
      if (
        artifact.name !== PROOF_NAME ||
        artifact.expired ||
        !Number.isSafeInteger(artifact.id) ||
        !Number.isSafeInteger(runId) ||
        runId === c.runId ||
        artifact.workflow_run?.head_branch !== c.headBranch
      )
        continue;
      if (++inspected > 3) break;
      const run = step(() => io.api(`repos/${c.repository}/actions/runs/${runId}`));
      if (
        run.id !== runId ||
        run.status !== "completed" ||
        run.conclusion !== "success" ||
        run.event !== "pull_request" ||
        run.workflow_id !== c.workflowId ||
        run.path !== ".github/workflows/ci.yml" ||
        run.head_branch !== c.headBranch ||
        run.head_repository?.full_name !== c.repository ||
        !SHA.test(run.head_sha)
      )
        continue;
      // GitHub 발급 reusable workflow 메타데이터가 실제 실행 SHA와 PR ref를 독립적으로 묶는다.
      const ref = `refs/pull/${c.prNumber}/merge`;
      const references = run.referenced_workflows?.filter(
        (workflow) =>
          (workflow.path === `${c.repository}/.github/workflows/ci-full.yml@${workflow.sha}` ||
            workflow.path === `${c.repository}/.github/workflows/ci-full.yml@${ref}`) &&
          workflow.ref === ref &&
          SHA.test(workflow.sha),
      );
      if (!Array.isArray(references) || references.length !== 1) continue;
      const testedSha = references[0].sha;
      const proof = step(() => io.readProof(artifact.id));
      if (
        proof.version !== 1 ||
        proof.repository !== c.repository ||
        proof.runId !== runId ||
        proof.workflowId !== c.workflowId ||
        proof.prNumber !== c.prNumber ||
        proof.baseSha !== c.baseSha ||
        proof.headSha !== run.head_sha ||
        proof.sourceDigest !== c.digest ||
        proof.sourceSha !== testedSha
      )
        continue;
      const report = step(() =>
        io.api(`repos/${c.repository}/actions/runs/${runId}/jobs?per_page=100`),
      );
      if (
        !Array.isArray(report.jobs) ||
        !FULL_JOBS.every((name) => {
          const jobs = report.jobs.filter((job) => job.name === name);
          return jobs.length === 1 && jobs[0].conclusion === "success";
        })
      )
        continue;
      step(() => io.ensureCommit(testedSha));
      if (
        step(() => io.parents(testedSha)).join(" ") !== `${c.baseSha} ${proof.headSha}` ||
        !step(() => io.ancestor(proof.headSha, c.headSha)) ||
        step(() => io.digest(testedSha)) !== c.digest
      )
        continue;
      return { reuse: true, reason: "같은PR/base/코드의 전체검사 성공 확인", sourceRun: runId };
    }
    return full("재사용할 수 있는 전체검사 성공 증거 없음");
  } catch {
    // API/다운로드/만료/파싱/Git 오류는 생략이 아니라 전체검사로 되돌린다.
    return full("성공 증거 조회·검증 실패 또는 시간예산 초과: 전체검사로 전환");
  }
}

export function gatePassed(planResult, reuse, sourceRun, results) {
  if (planResult !== "success") return false;
  if (reuse === "true") return /^[1-9][0-9]*$/.test(sourceRun);
  return reuse === "false" && results.length > 0 && results.every((result) => result === "success");
}

function git(args) {
  return execFileSync("git", args, { maxBuffer: 32 * 1024 * 1024, timeout: 30_000 });
}
function parents(sha) {
  return git(["show", "-s", "--format=%P", sha]).toString().trim().split(" ");
}
function digest(sha) {
  return materialDigest(git(["ls-tree", "-rz", "--full-tree", sha]));
}
function api(path, binary = false) {
  const bytes = execFileSync("gh", ["api", path], { maxBuffer: 2 * 1024 * 1024, timeout: 20_000 });
  return binary ? bytes : JSON.parse(bytes.toString("utf8"));
}
function context(args) {
  const event = JSON.parse(readFileSync(args.event, "utf8"));
  const pr = event.pull_request;
  const sourceSha = git(["rev-parse", "HEAD"]).toString().trim();
  return {
    eventName: args.name,
    repository: args.repository,
    runId: Number(args.run),
    workflowId: Number(args.workflow ?? 0),
    prNumber: Number(event.number ?? 0),
    headRepository: pr?.head?.repo?.full_name ?? "",
    headBranch: pr?.head?.ref ?? "",
    baseSha: pr?.base?.sha ?? "",
    headSha: pr?.head?.sha ?? "",
    sourceSha,
    digest: digest(sourceSha),
  };
}
function output(file, values) {
  appendFileSync(
    file,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  );
}

export function main(argv) {
  const [command, ...rest] = argv;
  const args = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i]?.startsWith("--") || rest[i + 1] === undefined) throw new Error("잘못된 인자");
    args[rest[i].slice(2)] = rest[i + 1];
  }
  if (command === "gate") {
    if (
      !gatePassed(args.plan, args.reuse, args.source, [
        args.full,
        ...(args.postgres === undefined ? [] : [args.postgres]),
      ])
    )
      throw new Error("전체검사 성공 또는 검증된 재사용을 확인할 수 없습니다.");
    console.log(
      args.reuse === "true"
        ? `전체검사 재사용: run ${args.source}`
        : "이번 실행의 전체검사 성공 확인",
    );
    return;
  }
  const c = context(args);
  if (command === "plan") {
    let decision = full("main/수동실행은 전체검사");
    if (c.eventName === "pull_request") {
      try {
        c.workflowId = api(`repos/${c.repository}/actions/runs/${c.runId}`).workflow_id;
      } catch {
        /* 근거 조회 실패 시 전체검사 */
      }
      decision = findReuse(c, {
        api,
        parents,
        digest,
        ancestor: (before, after) =>
          spawnSync("git", ["merge-base", "--is-ancestor", before, after], { timeout: 30_000 })
            .status === 0,
        ensureCommit: (sha) => git(["fetch", "--no-tags", "origin", sha]),
        readProof: (id) => {
          const dir = mkdtempSync(join(args.temp, "ci-proof-"));
          try {
            const zip = join(dir, "proof.zip");
            writeFileSync(zip, api(`repos/${c.repository}/actions/artifacts/${id}/zip`, true));
            return JSON.parse(
              execFileSync("unzip", ["-p", zip, "proof.json"], {
                timeout: 10_000,
                maxBuffer: 64 * 1024,
              }).toString("utf8"),
            );
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        },
      });
    }
    output(args.output, {
      reuse: String(decision.reuse),
      digest: c.digest,
      workflow: c.workflowId,
      source: decision.sourceRun ?? "",
    });
    appendFileSync(
      args.summary,
      `## CI 실행 판정\n\n${decision.reason}\n\n` +
        (decision.reuse
          ? `원본 전체검사: https://github.com/${c.repository}/actions/runs/${decision.sourceRun}\n\n문서 외 Git 트리 SHA-256: \`${c.digest}\`\n`
          : "전체 회귀·PostgreSQL·빌드 및 보안검사를 실행합니다.\n"),
    );
    console.log(decision.reason);
    return;
  }
  if (command === "proof") {
    if (
      !validContext(c) ||
      c.digest !== args.digest ||
      parents(c.sourceSha).join(" ") !== `${c.baseSha} ${c.headSha}`
    ) {
      output(args.output, { created: "false" });
      console.log("재사용 증거를 발급할 수 없음: 다음 변경도 전체검사");
      return;
    }
    writeFileSync(
      args.file,
      JSON.stringify({
        version: 1,
        repository: c.repository,
        runId: c.runId,
        workflowId: c.workflowId,
        prNumber: c.prNumber,
        baseSha: c.baseSha,
        headSha: c.headSha,
        sourceSha: c.sourceSha,
        sourceDigest: c.digest,
      }),
    );
    output(args.output, { created: "true" });
    return;
  }
  throw new Error("지원하지 않는 CI 명령");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch {
    console.error("CI 판정을 완료하지 못했습니다. 성공으로 처리하지 않습니다.");
    process.exitCode = 1;
  }
}
