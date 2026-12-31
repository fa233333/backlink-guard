import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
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
}

function headers(token?: string): Record<string, string> {
  const result: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "backlink-guard",
  };
  if (token) result.Authorization = `Bearer ${token}`;
  return result;
}

function isRateLimited(response: Response): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  return response.headers.get("x-ratelimit-remaining") === "0" || response.headers.get("retry-after") !== null;
}

async function request(url: string, options: CollectOptions): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetchImpl(url, { headers: headers(options.token) });
    if (!isRateLimited(response)) return response;
    const retry = Number(response.headers.get("retry-after") ?? "1");
    await sleep(Math.max(1, Number.isFinite(retry) ? retry : 1) * 1000);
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
  const contents = fs.readFileSync(outFile, "utf8");
  const prefix = repo.toLowerCase() + "#";
  for (const line of contents.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line);
    } catch {
      throw new GuardError(`Cannot resume from invalid JSONL in ${outFile}`);
    }
    if (!row || typeof row.id !== "string" || !row.id || typeof row.url !== "string"
      || typeof row.kind !== "string" || typeof row.body !== "string") {
      throw new GuardError(`Cannot resume from invalid JSONL in ${outFile}`);
    }
    const id = row.id.toLowerCase();
    if (!id.startsWith(prefix)) throw new GuardError("Collection output belongs to a different repository");
    ids.add(id);
  }
  return { ids, separator: contents && !contents.endsWith("\n") ? "\n" : "" };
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
    || (state.repo !== undefined && typeof state.repo !== "string")) {
    throw new GuardError("Collection state file is invalid");
  }
  // Older checkpoints have only page and written. Check their JSONL IDs as well.
  if (state.repo !== undefined && state.repo.toLowerCase() !== repo.toLowerCase()) {
    throw new GuardError("Collection state belongs to a different repository");
  }
  return { repo, page: state.page, written: state.written };
}

function outputPath(file: string): string {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return fs.realpathSync(file);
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
  if (!/^[^/\s]+\/[^/\s]+$/.test(options.repo)) throw new GuardError("Repository must look like owner/name");
  if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new GuardError("Collection limit must be a positive integer");

  const outFile = outputPath(options.outFile);
  const stateFile = options.stateFile ? outputPath(options.stateFile) : undefined;
  if (stateFile === outFile) throw new GuardError("Collection output and state must be different files");
  const checkpoint = stateFile && fs.existsSync(stateFile) ? readState(stateFile, options.repo) : undefined;
  if (checkpoint && !fs.existsSync(outFile)) {
    throw new GuardError(`Cannot resume collection because ${outFile} is missing`);
  }
  const state = checkpoint ?? { repo: options.repo, page: 1, written: 0 };
  const snapshot = checkpoint ? readExistingIds(outFile, options.repo) : { ids: new Set<string>(), separator: "" };
  if (snapshot.ids.size < state.written) {
    throw new GuardError("Cannot resume collection: output has fewer records than the saved state");
  }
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

  let complete = false;
  while (state.written < options.limit) {
    const url = `https://api.github.com/repos/${options.repo}/issues?state=all&per_page=100&page=${state.page}`;
    const response = await request(url, options);
    const items = await readPage(response, "issue");
    // Keep the previous snapshot intact until the first page is usable.
    if (!checkpoint && state.page === 1) fs.writeFileSync(outFile, "");
    if (!items.length && !hasNextPage(response)) {
      complete = true;
      saveState();
      break;
    }

    let stoppedAtLimit = false;
    for (const item of items) {
      if (state.written >= options.limit) {
        stoppedAtLimit = true;
        break;
      }
      const issueId = `${options.repo}#${item.id}`;
      const issueUrl = `https://github.com/${options.repo}/issues/${item.id}`;
      appendRecord({
        id: issueId,
        url: item.url || issueUrl,
        kind: item.pull ? "pull" : "issue",
        body: item.body,
      });
      if (!item.hasComments) continue;

      let commentPage = 1;
      let moreComments = true;
      while (moreComments) {
        if (state.written >= options.limit) {
          stoppedAtLimit = true;
          break;
        }
        const commentsUrl = `https://api.github.com/repos/${options.repo}/issues/${item.id}/comments?per_page=100&page=${commentPage}`;
        const commentsResponse = await request(commentsUrl, options);
        const comments = await readPage(commentsResponse, "comment");
        for (const comment of comments) {
          if (state.written >= options.limit) {
            stoppedAtLimit = true;
            break;
          }
          appendRecord({
            id: `${issueId}/comment-${comment.id}`,
            url: comment.url || `${issueUrl}#issuecomment-${comment.id}`,
            kind: "comment",
            body: comment.body,
          });
        }
        if (stoppedAtLimit) break;
        moreComments = hasNextPage(commentsResponse);
        commentPage += 1;
      }
      if (stoppedAtLimit) break;
    }

    if (stoppedAtLimit) {
      complete = false;
      saveState();
      break;
    }

    complete = !hasNextPage(response);
    state.page += 1;
    saveState();
    if (complete) break;
  }

  return { written: state.written, complete };
}
