import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { type Envelope, sealBytes, unsealBytes } from "./crypto";
import { contractUploadPages } from "./schema";
import { ContractError } from "./terms";
import { UPLOAD_MB, UPLOAD_PAGES, type Upload } from "./upload";

// 한 문서의 그림 합계. 완료 문서(16MB)에 글꼴과 서명 기록이 함께 들어갈 자리를 남긴다.
const MAX_IMAGES = 14_000_000;
// 개발 PC에서 글자가 많은 30쪽은 5초, 300dpi 컬러 스캔 30쪽(10MB)은 약 20초 걸린다.
const TIMEOUT = 60_000;
// 작업자 하나의 전체 메모리
const MEMORY = 1_000_000_000;
const RUNNING = 2;
const WAITING = 4;
export type Converted = {
  fileHash: string;
  pages: { width: number; height: number; hash: string; image: Buffer }[];
  // 원본에는 있지만 그림에 들어가지 않은 것
  omitted: string[];
};
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const REASONS: Record<string, string> = {
  invalid: "PDF 파일을 읽을 수 없습니다. 파일이 깨졌거나 PDF가 아닙니다.",
  encrypted: "암호나 사용 제한이 걸린 PDF는 받지 않습니다. 제한을 푼 파일을 올리세요.",
  signed: "이미 전자서명됐거나 전자서명 칸이 있는 PDF는 받지 않습니다. 서명 전의 파일을 올리세요.",
  unsupported: "이 앱에서 쓸 수 없는 종류의 PDF입니다. 일반 PDF로 다시 저장해 올리세요.",
  pages: `${UPLOAD_PAGES}쪽까지 올릴 수 있습니다.`,
  timeout:
    "바꾸는 데 시간이 너무 오래 걸려 멈췄습니다. 쪽수를 줄이거나 해상도를 낮춰 다시 올리세요.",
  broken: "읽을 수 없는 내용이 있어 빠질 수 있습니다. 일반 PDF로 다시 저장해 올리세요.",
  memory:
    "그림이 너무 크거나 많아 바꿀 수 없습니다. 해상도를 낮추거나(300dpi 이하) 쪽수를 줄여 올리세요.",
  size: "그림이 많아 바꾼 결과가 너무 큽니다. 쪽수를 줄이거나 해상도를 낮춰 다시 저장하세요.",
};
const refuse = (code: string) => new ContractError("INPUT", REASONS[code] ?? REASONS.invalid);

// 한꺼번에 여러 개를 바꾸다 서버 메모리가 모자라지 않게 순서를 기다리게 한다.
// 한 사람이나 한 회사가 자리를 다 차지하지 못하게 사람은 1개, 회사는 2개(기다리는 것 포함)까지 받는다.
export type Owner = { tenant: string; user: string };
let running = 0;
const queue: (() => void)[] = [];
const held = new Map<string, number>();
const hold = (key: string, by: number) => {
  const next = (held.get(key) ?? 0) + by;
  if (next) held.set(key, next);
  else held.delete(key);
};
const busy = () =>
  new ContractError("CONFLICT", "지금 PDF를 바꾸는 일이 많습니다. 잠시 뒤 다시 올리세요.");
const stopped = () => new ContractError("CONFLICT", "올리기를 멈췄습니다.");
async function turn<T>(owner: Owner, signal: AbortSignal | undefined, fn: () => Promise<T>) {
  const user = `user:${owner.user}`;
  const tenant = `tenant:${owner.tenant}`;
  if (signal?.aborted) throw stopped();
  if (held.get(user))
    throw new ContractError("CONFLICT", "앞서 올린 PDF를 바꾸고 있습니다. 끝난 뒤 다시 올리세요.");
  if ((held.get(tenant) ?? 0) >= 2) throw busy();
  if (running >= RUNNING && queue.length >= WAITING) throw busy();
  hold(user, 1);
  hold(tenant, 1);
  try {
    if (running >= RUNNING)
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener("abort", leave);
          resolve();
        };
        const leave = () => {
          queue.splice(queue.indexOf(go), 1);
          reject(stopped());
        };
        queue.push(go);
        signal?.addEventListener("abort", leave, { once: true });
      });
    else running++;
    try {
      return await fn();
    } finally {
      // 기다리는 일이 있으면 자리를 그대로 넘긴다.
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  } finally {
    hold(user, -1);
    hold(tenant, -1);
  }
}

// 별도 프로세스에서 쪽마다 그림으로 바꾼다(P1). 환경변수를 하나도 넘기지 않아 암호화 키나 DB 주소를 알 수 없고,
// 파일 읽기는 라이브러리와 글꼴만 된다. 오래 걸리거나 출력이 크면 끊는다.
function run(file: Uint8Array, signal?: AbortSignal): Promise<Buffer> {
  // 실행할 때 정해지는 경로다. 빌드가 프로젝트 전체를 묶지 않게 하고, 필요한 파일은 next.config.ts에 적는다.
  const root = process.cwd();
  const readable = ["node_modules", "workers", "assets", "package.json"];
  const child = spawn(
    process.execPath,
    [
      "--max-old-space-size=512",
      "--no-warnings",
      "--permission",
      ...readable.map((name) => `--allow-fs-read=${join(/* turbopackIgnore: true */ root, name)}`),
      "--allow-addons",
      join(/* turbopackIgnore: true */ root, "workers", "pdf-pages.mjs"),
      String(UPLOAD_PAGES),
      String(MAX_IMAGES),
      join(/* turbopackIgnore: true */ root, "assets", "fonts", "NanumGothic-Regular.ttf"),
      String(MEMORY),
    ],
    // Next의 형식은 NODE_ENV를 요구하지만 일부러 아무것도 넘기지 않는다.
    { env: {} as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
  );
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    const stop = (error: ContractError) => {
      child.kill("SIGKILL");
      reject(error);
    };
    const cancel = () => stop(stopped());
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const timer = setTimeout(() => stop(refuse("timeout")), TIMEOUT);
    // 큰 그림 하나를 푸는 동안에는 작업자가 스스로 재지 못한다. 운영 환경(Linux)에서는 밖에서도 잰다.
    const watch =
      process.platform === "linux"
        ? setInterval(() => {
            readFile(`/proc/${child.pid}/status`, "utf8").then(
              (text) => {
                if (Number(/VmRSS:\s+(\d+)/.exec(text)?.[1]) * 1024 > MEMORY)
                  stop(refuse("memory"));
              },
              () => {},
            );
          }, 50)
        : undefined;
    const clear = () => {
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener("abort", cancel);
    };
    child.stdout.on("data", (part: Buffer) => {
      size += part.length;
      if (size > MAX_IMAGES + 100_000) return stop(refuse("size"));
      parts.push(part);
    });
    child.on("error", (error) => {
      clear();
      reject(error);
    });
    child.on("close", (code) => {
      clear();
      if (code === 0) resolve(Buffer.concat(parts));
      else reject(refuse("invalid"));
    });
    // 작업자가 먼저 끝나면 남은 입력을 보내지 못한다. 결과는 close에서 판정한다.
    child.stdin.on("error", () => {});
    child.stdin.end(file);
  });
}

// JPEG 머리글에 적힌 실제 크기. 완료 PDF는 이 크기로 그린다.
function jpegSize(image: Buffer) {
  if (image[0] !== 0xff || image[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < image.length && image[at] === 0xff; ) {
    const marker = image[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: image.readUInt16BE(at + 7), height: image.readUInt16BE(at + 5) };
    at += 2 + image.readUInt16BE(at + 2);
  }
  return null;
}
function omittedOf(input: unknown, pages: number) {
  const v = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const notes = (Array.isArray(v.notes) ? v.notes : []).filter(
    (n) => Number.isInteger(n) && n >= 1 && n <= pages,
  );
  return [
    ...(notes.length ? [`${notes.join(", ")}쪽의 메모나 인쇄하지 않는 글상자`] : []),
    ...(v.layers === true ? ["화면에만 보이고 인쇄하지 않는 층"] : []),
    ...(v.files === true ? ["PDF에 첨부된 파일"] : []),
  ];
}

export async function convertPdf(
  file: Uint8Array,
  owner: Owner,
  signal?: AbortSignal,
): Promise<Converted> {
  if (!file.length || file.length > UPLOAD_MB * 1024 * 1024)
    throw new ContractError("INPUT", `PDF는 ${UPLOAD_MB}MB까지 올릴 수 있습니다.`);
  const output = await turn(owner, signal, () => run(file, signal));
  const line = output.indexOf(10);
  let head: {
    error?: unknown;
    pages?: { width: number; height: number; bytes: number }[];
    omitted?: unknown;
  };
  try {
    head = JSON.parse(output.subarray(0, Math.max(0, line)).toString("utf8"));
  } catch {
    throw refuse("invalid");
  }
  if (head.error || !Array.isArray(head.pages)) throw refuse(String(head.error));
  let at = line + 1;
  // 작업자를 믿지 않고 형식을 다시 확인한다. JPEG가 아니면 저장하지 않는다.
  const pages = head.pages.map(({ width, height, bytes }) => {
    const image = output.subarray(at, at + Number(bytes));
    at += Number(bytes);
    const size = image.length === bytes ? jpegSize(image) : null;
    const ok =
      [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 2400) &&
      size?.width === width &&
      size.height === height;
    if (!ok) throw refuse("invalid");
    return { width, height, hash: sha256(image), image };
  });
  if (!pages.length || pages.length > UPLOAD_PAGES || at !== output.length) throw refuse("invalid");
  return { fileHash: sha256(file), pages, omitted: omittedOf(head.omitted, pages.length) };
}

const address = (tenant: string, upload: string, page: number) => ({
  tenant,
  document: `page:${upload}:${page}`,
  revision: 1,
});
export async function storePages(
  sp: Tx,
  keys: RecordKeys,
  target: { tenant: string; document: string; upload: string; actor: string },
  images: Buffer[],
) {
  // 바꾼 파일의 앞 그림도 이력으로 남으므로 횟수를 제한한다. DB도 같은 함수로 막는다.
  const found = await sp.execute(
    sql`select app_econtract_upload_room(${target.document}::uuid, ${target.upload}::uuid) as ok`,
  );
  if (!(found.rows[0] as { ok: boolean }).ok)
    throw new ContractError(
      "INPUT",
      "한 계약에서 파일은 10개까지 올릴 수 있습니다. 새 계약을 만드세요.",
    );
  // 한 번에 보내는 양을 줄이려고 한 쪽씩 넣는다.
  for (const [i, image] of images.entries())
    await sp.insert(contractUploadPages).values({
      documentId: target.document,
      uploadId: target.upload,
      page: i + 1,
      sealed: sealBytes(image, address(target.tenant, target.upload, i + 1), keys),
      createdBy: target.actor,
    });
}
// 볼 자격은 DB 함수가 확인한다. 저장된 그림이 계약에 적힌 해시와 다르면 주지 않는다.
export async function loadPage(
  tx: Tx,
  keys: RecordKeys,
  tenant: string,
  document: string,
  upload: Upload | undefined,
  page: number,
) {
  const expected = Number.isInteger(page) ? upload?.pages[page - 1] : undefined;
  if (!upload || !expected) throw new ContractError("NOT_FOUND", "계약서 쪽을 찾을 수 없습니다.");
  const found = await tx.execute(
    sql`select sealed from app_econtract_page(${document}::uuid, ${upload.id}::uuid, ${page}::integer)`,
  );
  const row = found.rows[0] as { sealed: Envelope } | undefined;
  if (!row) throw new ContractError("NOT_FOUND", "계약서 쪽을 찾을 수 없습니다.");
  const image = unsealBytes(row.sealed, address(tenant, upload.id, page), keys);
  if (sha256(image) !== expected.hash)
    throw new ContractError(
      "CRYPTO",
      "보관된 계약서 쪽이 기록과 다릅니다. 담당자에게 확인을 요청하세요.",
    );
  return image;
}
