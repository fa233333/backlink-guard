import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { claimCollectionFile } from "./collection-lock.js";
import { jsonlRows } from "./jsonl-rows.js";
import { GuardError } from "./types.js";

export interface CollectOptions {
  repo: string;
  outFile: string;
  limit: number;
  stateFile?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface CollectState {
  repo: string;
  page: number;
  written: number;
  complete: boolean;
}

function headers(token?: string): Record<string, string> {
  const result: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "backlink-guard",
  };
  if (token) result.Authorization = `Bearer ${token}`;
  return result;
}

async function isRateLimited(response: Response): Promise<boolean> {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")) return true;

  // GitHub can report a secondary limit while the primary quota is still positive.
  try {
    const body: unknown = await response.json();
    return !!body && typeof body === "object" && "message" in body && typeof body.message === "string"
      && /^(?:you have exceeded a secondary rate limit|secondary rate limit exceeded)\b/i.test(body.message.trim());
  } catch {
    return false;
  }
}

function retryDelay(response: Response, attempt: number): number {
  const after = response.headers.get("retry-after");
  if (after) {
    const ms = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
    if (Number.isFinite(ms)) return Math.max(1000, ms);
  }
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (response.headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset) && reset > 0) {
    return Math.max(1000, reset * 1000 - Date.now());
  }
  // For secondary limits without a reset time, GitHub asks clients to wait at least a minute.
  return 60_000 * 2 ** attempt;
}

async function request(url: string, options: CollectOptions): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const attempts = 3;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const response = await fetchImpl(url, { headers: headers(options.token) });
    if (response.ok) return response;
    const limited = await isRateLimited(response);
    if (!response.bodyUsed) await response.body?.cancel();
    if (!limited) return response;
    if (attempt + 1 === attempts) break;
    const delay = retryDelay(response, attempt);
    if (delay > 2_147_483_647) throw new GuardError("GitHub retry delay exceeds the supported timer range");
    await sleep(delay);
  }
  throw new GuardError("GitHub rate limit retries exhausted");
}

function hasNextPage(response: Response): boolean {
  return /;\s*rel="next"/i.test(response.headers.get("link") ?? "");
}

async function readPage(response: Response, kind: "issue" | "comment") {
  if (!response.ok) {
    const label = kind === "issue" ? "GitHub request" : "GitHub comment request";
    throw new GuardError(`${label} failed with ${response.status}`);
  }
  const message = `GitHub returned invalid ${kind} data`;
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new GuardError(message);
  }
  if (!Array.isArray(parsed)) throw new GuardError(message);
  return parsed.map((entry: unknown) => {
    if (!entry || typeof entry !== "object") throw new GuardError(message);
    const row = entry as Record<string, unknown>;
    const id = kind === "issue" ? row.number : row.id;
    const body = row.body ?? "";
    const url = row.html_url ?? "";
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1
      || typeof body !== "string" || typeof url !== "string") throw new GuardError(message);
    return { id, body, url, pull: Boolean(row.pull_request), hasComments: row.comments !== 0 };
  });
}

function readExistingIds(outFile: string, repo: string) {
  const ids = new Set<string>();
  const prefix = repo.toLowerCase() + "#";
  let separator = "";
  for (const row of jsonlRows(outFile)) {
    const id = row.id.toLowerCase();
    if (!id.startsWith(prefix)) throw new GuardError("Collection output belongs to a different repository");
    ids.add(id);
    separator = row.terminated ? "" : "\n";
  }
  return { ids, separator };
}

function readState(file: string, repo: string): CollectState {
  let state: Partial<CollectState>;
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new GuardError("Collection state file is invalid");
  }
  if (!state || typeof state.page !== "number" || !Number.isSafeInteger(state.page) || state.page < 1
    || typeof state.written !== "number" || !Number.isSafeInteger(state.written) || state.written < 0
    || (state.repo !== undefined && typeof state.repo !== "string")
    || (state.complete !== undefined && typeof state.complete !== "boolean")) {
    throw new GuardError("Collection state file is invalid");
  }
  // Older checkpoints have only page and written. Check their JSONL IDs as well.
  if (state.repo !== undefined && state.repo.toLowerCase() !== repo.toLowerCase()) {
    throw new GuardError("Collection state belongs to a different repository");
  }
  return { repo, page: state.page, written: state.written, complete: state.complete ?? false };
}

function outputPath(file: string): string {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    const real = fs.realpathSync(file);
    const stats = fs.statSync(real);
    if (!stats.isFile() || stats.nlink > 1) {
      throw new GuardError(`Collection requires a regular file without hard links: ${file}`);
    }
    return real;
  }
  return path.join(fs.realpathSync(dir), path.basename(file));
}

function writeState(file: string, state: CollectState) {
  // Rename on the same filesystem so a failed write leaves the old checkpoint usable.
  const temporary = path.join(path.dirname(file), `.backlink-guard-${randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(state));
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

export async function collectGitHub(options: CollectOptions): Promise<{ written: number; complete: boolean }> {
  const parts = options.repo.split("/");
  if (parts.length !== 2 || parts.some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === "." || part === "..")) {
    throw new GuardError("Repository must look like owner/name");
  }
  if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new GuardError("Collection limit must be a positive integer");

  const outFile = outputPath(options.outFile);
  const stateFile = options.stateFile ? outputPath(options.stateFile) : undefined;
  if (stateFile === outFile) throw new GuardError("Collection output and state must be different files");
  const output = claimCollectionFile(outFile);
  try {
    if (!stateFile) {
      const original = fs.lstatSync(outFile, { bigint: true, throwIfNoEntry: false });
      if (original) fs.accessSync(outFile, fs.constants.W_OK);
      const result = await collectSnapshot(options, output.stagingFile);
      const current = fs.lstatSync(outFile, { bigint: true, throwIfNoEntry: false });
      if (current?.dev !== original?.dev || current?.ino !== original?.ino
        || current?.size !== original?.size || current?.ctimeNs !== original?.ctimeNs) {
        throw new GuardError("Collection output changed while collecting, refusing to replace it");
      }
      if (original) fs.chmodSync(output.stagingFile, Number(original.mode) & 0o777);
      fs.renameSync(output.stagingFile, outFile);
      return result;
    }
    const checkpoint = claimCollectionFile(stateFile);
    try {
      return await collectSnapshot(options, outFile, stateFile);
    } finally {
      checkpoint.release();
    }
  } finally {
    output.release();
  }
}

async function collectSnapshot(options: CollectOptions, outFile: string, stateFile?: string) {
  const checkpoint = stateFile && fs.existsSync(stateFile) ? readState(stateFile, options.repo) : undefined;
  if (checkpoint && !fs.existsSync(outFile)) {
    throw new GuardError(`Cannot resume collection because ${outFile} is missing`);
  }
  const state = checkpoint ?? { repo: options.repo, page: 1, written: 0, complete: false };
  const snapshot = checkpoint ? readExistingIds(outFile, options.repo) : { ids: new Set<string>(), separator: "" };
  if (snapshot.ids.size < state.written) {
    throw new GuardError("Cannot resume collection: output has fewer records than the saved state");
  }
  if (state.complete && state.written === snapshot.ids.size) return { written: state.written, complete: true };
  state.complete = false;
  state.written = snapshot.ids.size;

  const saveState = () => {
    if (stateFile) writeState(stateFile, state);
  };

  const appendRecord = (record: { id: string; url: string; kind: string; body: string }) => {
    const id = record.id.toLowerCase();
    if (snapshot.ids.has(id)) return;
    fs.appendFileSync(outFile, `${snapshot.separator}${JSON.stringify(record)}\n`);
    snapshot.separator = "";
    snapshot.ids.add(id);
    state.written = snapshot.ids.size;
    saveState();
  };

  const finish = (complete: boolean) => {
    state.complete = complete;
    saveState();
    return { written: state.written, complete };
  };

  while (state.written < options.limit) {
    const url = `https://api.github.com/repos/${options.repo}/issues?state=all&per_page=100&page=${state.page}`;
    const response = await request(url, options);
    const items = await readPage(response, "issue");
    // Keep the previous snapshot intact until the first page is usable.
    if (stateFile && !checkpoint && state.page === 1) fs.writeFileSync(outFile, "");
    if (!items.length && !hasNextPage(response)) return finish(true);

    for (const item of items) {
      if (state.written >= options.limit) return finish(false);
      const issueId = `${options.repo}#${item.id}`;
      const issueUrl = `https://github.com/${options.repo}/issues/${item.id}`;
      appendRecord({
        id: issueId,
        url: item.url || issueUrl,
        kind: item.pull ? "pull" : "issue",
        body: item.body,
      });
      if (!item.hasComments) continue;

      for (let commentPage = 1; ; commentPage += 1) {
        if (state.written >= options.limit) return finish(false);
        const commentsUrl = `https://api.github.com/repos/${options.repo}/issues/${item.id}/comments?per_page=100&page=${commentPage}`;
        const commentsResponse = await request(commentsUrl, options);
        const comments = await readPage(commentsResponse, "comment");
        for (const comment of comments) {
          if (state.written >= options.limit) return finish(false);
          appendRecord({
            id: `${issueId}/comment-${comment.id}`,
            url: comment.url || `${issueUrl}#issuecomment-${comment.id}`,
            kind: "comment",
            body: comment.body,
          });
        }
        if (!hasNextPage(commentsResponse)) break;
      }
    }

    state.page += 1;
    if (!hasNextPage(response)) return finish(true);
    saveState();
  }

  return finish(false);
}
