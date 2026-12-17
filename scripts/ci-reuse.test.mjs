import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  allowedDocument,
  FULL_JOBS,
  findReuse,
  gatePassed,
  materialDigest,
  PROOF_NAME,
} from "./ci-reuse.mjs";

const sha = (n) => String(n).repeat(40);
function tempFixture() {
  mkdirSync(".data", { recursive: true });
  return mkdtempSync(join(".data", "ci-reuse-test-"));
}
const entry = (path, n = 1, mode = "100644", type = "blob") =>
  `${mode} ${type} ${sha(n)}\t${path}\0`;
function fixture() {
  const c = {
    eventName: "pull_request",
    repository: "owner/repo",
    headRepository: "owner/repo",
    prNumber: 34,
    headBranch: "chore/ci",
    baseSha: sha(1),
    headSha: sha(2),
    sourceSha: sha(3),
    runId: 200,
    workflowId: 10,
    digest: "d".repeat(64),
  };
  const artifact = {
    id: 9,
    name: PROOF_NAME,
    expired: false,
    workflow_run: { id: 100, head_branch: c.headBranch },
  };
  const run = {
    id: 100,
    status: "completed",
    conclusion: "success",
    event: "pull_request",
    workflow_id: 10,
    path: ".github/workflows/ci.yml",
    head_branch: c.headBranch,
    head_sha: sha(4),
    head_repository: { full_name: c.repository },
    referenced_workflows: [
      {
        path: `${c.repository}/.github/workflows/ci-full.yml@${sha(5)}`,
        ref: `refs/pull/${c.prNumber}/merge`,
        sha: sha(5),
      },
    ],
  };
  const proof = {
    version: 1,
    repository: c.repository,
    runId: 100,
    workflowId: 10,
    prNumber: c.prNumber,
    baseSha: c.baseSha,
    headSha: run.head_sha,
    sourceSha: sha(5),
    sourceDigest: c.digest,
  };
  const jobs = FULL_JOBS.map((name) => ({ name, conclusion: "success" }));
  const io = {
    api: (path) =>
      path.includes("/artifacts?")
        ? { artifacts: [artifact] }
        : path.includes("/jobs?")
          ? { jobs }
          : run,
    readProof: () => proof,
    ensureCommit: () => {},
    parents: (value) => [c.baseSha, value === c.sourceSha ? c.headSha : proof.headSha],
    ancestor: () => true,
    digest: () => c.digest,
  };
  return { c, artifact, run, proof, jobs, io };
}

test("허용 문서만 제외하고 CI/지침/실행 문서는 해시에 포함한다", () => {
  for (const path of ["README.md", "PRD.md", "CLAUDE.md", "docs/guide.md", "docs/sub/기록.md"])
    assert.equal(allowedDocument(path), true, path);
  for (const path of [
    "src/readme.md",
    ".github/README.md",
    ".claude/skills/finish-task/SKILL.md",
    "scripts/help.md",
    "docs/architecture.html",
    "docs/demo.mdx",
    "docs/migration-guide.md",
    "package-lock.json",
  ])
    assert.equal(allowedDocument(path), false, path);
  assert.equal(allowedDocument("README.md", "100755"), false);
  assert.equal(allowedDocument("README.md", "120000"), false);
});
test("문서 내용·추가·삭제만 바뀌면 비문서 해시는 같다", () => {
  const source = entry("src/app.ts");
  assert.equal(
    materialDigest(source + entry("README.md", 2)),
    materialDigest(source + entry("docs/new.md", 3)),
  );
  assert.equal(materialDigest(source), materialDigest(source + entry("PRD.md", 4)));
});
for (const path of [
  "src/app.ts",
  "src/app.test.ts",
  "package-lock.json",
  ".github/workflows/ci.yml",
  ".claude/skills/finish-task/SKILL.md",
  "docs/app.html",
  "docs/migration-guide.md",
]) {
  test(`코드/설정변경 해시 구분: ${path}`, () => {
    assert.notEqual(materialDigest(entry(path, 1)), materialDigest(entry(path, 2)));
    assert.notEqual(materialDigest(entry(path, 1)), materialDigest(""));
  });
}
test("이름/권한/심볼릭링크/서브모듈은 해시에 포함한다", () => {
  assert.notEqual(materialDigest(entry("src/a.ts")), materialDigest(entry("src/b.ts")));
  assert.notEqual(
    materialDigest(entry("README.md")),
    materialDigest(entry("README.md", 1, "100755")),
  );
  assert.notEqual(materialDigest(""), materialDigest(entry("docs/link.md", 1, "120000")));
  assert.notEqual(materialDigest(""), materialDigest(entry("vendor", 1, "160000", "commit")));
  assert.throws(() => materialDigest("broken\0"));
  assert.throws(() => materialDigest(entry("src/a.ts").slice(0, -1)));
});
test("같은PR/base/코드·이전실제두job성공·merge부모확인 때만 재사용", () => {
  const { c, io } = fixture();
  assert.deepEqual(findReuse(c, io), {
    reuse: true,
    reason: "같은PR/base/코드의 전체검사 성공 확인",
    sourceRun: 100,
  });
});
for (const name of ["push", "workflow_dispatch", "pull_request_target"]) {
  test(`${name}는 증거조회 없이 전체검사`, () => {
    const { c, io } = fixture();
    c.eventName = name;
    io.api = () => {
      throw new Error("조회하면 안 됩니다.");
    };
    assert.equal(findReuse(c, io).reuse, false);
  });
}
const cases = [
  [
    "다른head저장소",
    (f) => {
      f.c.headRepository = "fork/repo";
    },
  ],
  [
    "잘못된source SHA",
    (f) => {
      f.c.sourceSha = "--help";
    },
  ],
  [
    "누락 workflow ID",
    (f) => {
      f.c.workflowId = 0;
    },
  ],
  [
    "증거만료",
    (f) => {
      f.artifact.expired = true;
    },
  ],
  [
    "다른artifact이름",
    (f) => {
      f.artifact.name = "fake";
    },
  ],
  [
    "현재run증거",
    (f) => {
      f.artifact.workflow_run.id = f.c.runId;
    },
  ],
  [
    "다른branch",
    (f) => {
      f.run.head_branch = "other";
    },
  ],
  [
    "다른workflow",
    (f) => {
      f.run.workflow_id = 11;
    },
  ],
  [
    "다른workflow파일",
    (f) => {
      f.run.path = ".github/workflows/fake.yml";
    },
  ],
  [
    "다른run저장소",
    (f) => {
      f.run.head_repository.full_name = "other/repo";
    },
  ],
  [
    "실패run",
    (f) => {
      f.run.conclusion = "failure";
    },
  ],
  [
    "취소run",
    (f) => {
      f.run.conclusion = "cancelled";
    },
  ],
  [
    "실행중run",
    (f) => {
      f.run.status = "in_progress";
    },
  ],
  [
    "수동run증거",
    (f) => {
      f.run.event = "workflow_dispatch";
    },
  ],
  [
    "proof버전변조",
    (f) => {
      f.proof.version = 2;
    },
  ],
  [
    "다른PR증거",
    (f) => {
      f.proof.prNumber++;
    },
  ],
  [
    "다른base",
    (f) => {
      f.proof.baseSha = sha(6);
    },
  ],
  [
    "다른proof저장소",
    (f) => {
      f.proof.repository = "other/repo";
    },
  ],
  [
    "다른proof run",
    (f) => {
      f.proof.runId = 99;
    },
  ],
  [
    "다른proof workflow",
    (f) => {
      f.proof.workflowId = 99;
    },
  ],
  [
    "다른proof head",
    (f) => {
      f.proof.headSha = sha(6);
    },
  ],
  [
    "다른proof해시",
    (f) => {
      f.proof.sourceDigest = "e".repeat(64);
    },
  ],
  [
    "실제Git트리변조",
    (f) => {
      f.io.digest = () => "e".repeat(64);
    },
  ],
  [
    "현재merge부모불일치",
    (f) => {
      f.io.parents = () => [sha(7), sha(8)];
    },
  ],
  [
    "이전merge부모불일치",
    (f) => {
      const original = f.io.parents;
      f.io.parents = (s) => (s === f.c.sourceSha ? original(s) : [sha(7), sha(8)]);
    },
  ],
  [
    "이전head가조상이아님",
    (f) => {
      f.io.ancestor = () => false;
    },
  ],
  [
    "전체job누락",
    (f) => {
      f.jobs.pop();
    },
  ],
  [
    "전체job이생략됨",
    (f) => {
      f.jobs[0].conclusion = "skipped";
    },
  ],
  [
    "전체job실패",
    (f) => {
      f.jobs[1].conclusion = "failure";
    },
  ],
  [
    "전체job중복",
    (f) => {
      f.jobs.push({ ...f.jobs[0] });
    },
  ],
  [
    "artifact없음",
    (f) => {
      f.io.api = () => ({ artifacts: [] });
    },
  ],
  [
    "API실패",
    (f) => {
      f.io.api = () => {
        throw new Error("내부오류");
      };
    },
  ],
  [
    "artifact다운로드실패",
    (f) => {
      f.io.readProof = () => {
        throw new Error("다운로드실패");
      };
    },
  ],
  [
    "proof손상",
    (f) => {
      f.io.readProof = () => null;
    },
  ],
  [
    "Gitfetch실패",
    (f) => {
      f.io.ensureCommit = () => {
        throw new Error("없음");
      };
    },
  ],
];
for (const [name, change] of cases) {
  test(`${name}이면 전체검사로 되돌린다`, () => {
    const f = fixture();
    change(f);
    assert.equal(findReuse(f.c, f.io).reuse, false);
  });
}
test("필수결과는 판정/전체실패를 은폐하지 않는다", () => {
  assert.equal(gatePassed("success", "false", "", ["success", "success"]), true);
  assert.equal(gatePassed("success", "true", "100", ["skipped"]), true);
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    assert.equal(gatePassed(result, "true", "100", ["skipped"]), false);
    assert.equal(gatePassed("success", "false", "", [result]), false);
  }
  assert.equal(gatePassed("success", "true", "", ["skipped"]), false);
  assert.equal(gatePassed("success", "unknown", "100", ["success"]), false);
});
test("CLI main/수동 판정은 설치·API 없이 전체검사를 출력한다", () => {
  const dir = tempFixture();
  const script = resolve("scripts/ci-reuse.mjs");
  try {
    execFileSync("git", ["init", "-q", dir]);
    writeFileSync(join(dir, "app.txt"), "합성 코드");
    execFileSync("git", ["-C", dir, "add", "app.txt"]);
    execFileSync("git", [
      "-C",
      dir,
      "-c",
      "user.name=CI test",
      "-c",
      "user.email=ci@synthetic.test",
      "-c",
      "core.hooksPath=",
      "commit",
      "-qm",
      "합성 Git 트리",
    ]);
    writeFileSync(join(dir, "event.json"), "{}");
    for (const name of ["push", "workflow_dispatch"]) {
      execFileSync(
        process.execPath,
        [
          script,
          "plan",
          "--event",
          "event.json",
          "--name",
          name,
          "--repository",
          "owner/repo",
          "--run",
          "200",
          "--output",
          `${name}.out`,
          "--summary",
          `${name}.md`,
          "--temp",
          ".",
        ],
        { cwd: dir },
      );
      assert.match(readFileSync(join(dir, `${name}.out`), "utf8"), /reuse=false/);
      assert.match(readFileSync(join(dir, `${name}.md`), "utf8"), /전체 회귀/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("같은 부모·다른 트리의 합성 merge를 artifact가 주장해도 거부한다", () => {
  const f = fixture();
  f.proof.sourceSha = sha(6);
  // 기존 부모/해시 fixture는 여전히 일치하지만 GitHub의 실제 실행 SHA는 5다.
  assert.equal(findReuse(f.c, f.io).reuse, false);
});
test("GitHub metadata의 SHA경로와 정확PR ref를 함께 확인한다", () => {
  const f = fixture();
  assert.equal(findReuse(f.c, f.io).reuse, true);
  f.run.referenced_workflows[0].path = `owner/repo/.github/workflows/ci-full.yml@${sha(6)}`;
  assert.equal(findReuse(f.c, f.io).reuse, false);
  f.run.referenced_workflows[0].path =
    "owner/repo/.github/workflows/ci-full.yml@refs/pull/34/merge";
  assert.equal(findReuse(f.c, f.io).reuse, true);
});
test("GitHub 실행 메타데이터의 PR/경로/SHA 결속이 없으면 전체검사", () => {
  for (const references of [
    undefined,
    [],
    [null],
    [{ path: "fake", ref: "refs/pull/34/merge", sha: sha(5) }],
    [
      {
        path: "owner/repo/.github/workflows/ci-full.yml@refs/pull/35/merge",
        ref: "refs/pull/35/merge",
        sha: sha(5),
      },
    ],
    [
      {
        path: "owner/repo/.github/workflows/ci-full.yml@refs/pull/34/merge",
        ref: "refs/heads/main",
        sha: sha(5),
      },
    ],
  ]) {
    const f = fixture();
    f.run.referenced_workflows = references;
    assert.equal(findReuse(f.c, f.io).reuse, false);
  }
});
test("실제 실행 SHA의 workflow·판정기 트리가 다르면 거부한다", () => {
  const f = fixture();
  f.io.digest = () => materialDigest(entry(".github/workflows/ci-full.yml", 8));
  assert.equal(findReuse(f.c, f.io).reuse, false);
});
test("누적 조회 시간예산이 끝나면 job 제한 전에 전체검사로 복귀한다", () => {
  const f = fixture();
  let elapsed = 0;
  let calls = 0;
  const api = f.io.api;
  f.io.now = () => elapsed;
  f.io.api = (path) => {
    calls++;
    elapsed += 31_000;
    return api(path);
  };
  assert.equal(findReuse(f.c, f.io).reuse, false);
  assert.equal(calls, 2);
});
test("runtime Markdown은 main trigger와 코드 해시에 포함한다", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const exclude = yaml.indexOf('"!docs/**/*.md"');
  const include = yaml.indexOf('"docs/migration-guide.md"');
  assert.ok(exclude >= 0 && include > exclude);
  assert.equal(allowedDocument("docs/migration-guide.md"), false);
});

test("증거 발급은 실제 merge부모/현재코드해시와 일치할 때만 허용한다", () => {
  const dir = tempFixture();
  const script = resolve("scripts/ci-reuse.mjs");
  const git = (...args) =>
    execFileSync("git", [
      "-C",
      dir,
      "-c",
      "user.name=CI test",
      "-c",
      "user.email=ci@synthetic.test",
      "-c",
      "core.hooksPath=",
      ...args,
    ]);
  try {
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    writeFileSync(join(dir, "app.txt"), "합성기준");
    git("add", "app.txt");
    git("commit", "-qm", "기준");
    const base = git("rev-parse", "HEAD").toString().trim();
    git("checkout", "-qb", "feature");
    writeFileSync(join(dir, "app.txt"), "합성변경");
    git("add", "app.txt");
    git("commit", "-qm", "코드변경");
    const head = git("rev-parse", "HEAD").toString().trim();
    git("checkout", "-q", "main");
    git("merge", "--no-ff", "-qm", "합성merge", "feature");
    const digest = materialDigest(git("ls-tree", "-rz", "--full-tree", "HEAD"));
    const event = {
      number: 34,
      pull_request: {
        head: { sha: head, ref: "feature", repo: { full_name: "owner/repo" } },
        base: { sha: base },
      },
    };
    writeFileSync(join(dir, "event.json"), JSON.stringify(event));
    const args = [
      script,
      "proof",
      "--event",
      "event.json",
      "--name",
      "pull_request",
      "--repository",
      "owner/repo",
      "--run",
      "200",
      "--workflow",
      "10",
      "--file",
      "proof.json",
      "--output",
      "out",
    ];
    execFileSync(process.execPath, [...args, "--digest", digest], { cwd: dir });
    const proof = JSON.parse(readFileSync(join(dir, "proof.json"), "utf8"));
    assert.equal(proof.sourceDigest, digest);
    assert.equal(proof.baseSha, base);
    assert.equal(proof.headSha, head);
    assert.equal(proof.runId, 200);
    assert.equal(proof.prNumber, 34);
    assert.match(readFileSync(join(dir, "out"), "utf8"), /created=true/);
    writeFileSync(join(dir, "out"), "");
    execFileSync(process.execPath, [...args, "--digest", "e".repeat(64)], { cwd: dir });
    assert.equal(readFileSync(join(dir, "out"), "utf8"), "created=false\n");
    event.pull_request.base.sha = sha(8);
    writeFileSync(join(dir, "event.json"), JSON.stringify(event));
    writeFileSync(join(dir, "out"), "");
    execFileSync(process.execPath, [...args, "--digest", digest], { cwd: dir });
    assert.equal(readFileSync(join(dir, "out"), "utf8"), "created=false\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
