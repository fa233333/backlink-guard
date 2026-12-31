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

function readExistingIds(outFile: string) {
  const ids = new Set<string>();
  const contents = fs.readFileSync(outFile, "utf8");
  for (const line of contents.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { id?: unknown };
      if (typeof row.id === "string" && row.id) ids.add(row.id);
    } catch {
      throw new GuardError(`Cannot resume from invalid JSONL in ${outFile}`);
    }
  }
  return { ids, separator: contents && !contents.endsWith("\n") ? "\n" : "" };
}

export async function collectGitHub(options: CollectOptions): Promise<{ written: number; complete: boolean }> {
  if (!/^[^/\s]+\/[^/\s]+$/.test(options.repo)) throw new GuardError("Repository must look like owner/name");
  if (!Number.isInteger(options.limit) || options.limit < 1) throw new GuardError("Collection limit must be a positive integer");
  if (options.stateFile && path.resolve(options.stateFile) === path.resolve(options.outFile)) {
    throw new GuardError("Collection output and state must be different files");
  }

  const resuming = Boolean(options.stateFile && fs.existsSync(options.stateFile));
  let state: CollectState = { page: 1, written: 0 };
  if (resuming) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(options.stateFile as string, "utf8"));
    } catch {
      throw new GuardError("Collection state file is invalid");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new GuardError("Collection state file is invalid");
    }
    state = parsed as CollectState;
    if (!fs.existsSync(options.outFile)) {
      throw new GuardError(`Cannot resume collection because ${options.outFile} is missing`);
    }
  }
  if (!Number.isInteger(state.page) || state.page < 1 || !Number.isInteger(state.written) || state.written < 0) {
    throw new GuardError("Collection state file is invalid");
  }

  fs.mkdirSync(path.dirname(options.outFile), { recursive: true });
  if (options.stateFile) fs.mkdirSync(path.dirname(options.stateFile), { recursive: true });
  const snapshot = resuming ? readExistingIds(options.outFile) : { ids: new Set<string>(), separator: "" };
  if (snapshot.ids.size < state.written) {
    throw new GuardError("Cannot resume collection: output has fewer records than the saved state");
  }
  state.written = snapshot.ids.size;

  const saveState = () => {
    if (options.stateFile) fs.writeFileSync(options.stateFile, JSON.stringify(state));
  };

  const appendRecord = (record: { id: string; url: string; kind: string; body: string }) => {
    if (snapshot.ids.has(record.id)) return;
    fs.appendFileSync(options.outFile, `${snapshot.separator}${JSON.stringify(record)}\n`);
    snapshot.separator = "";
    snapshot.ids.add(record.id);
    state.written = snapshot.ids.size;
    saveState();
  };

  let complete = false;
  while (state.written < options.limit) {
    const url = `https://api.github.com/repos/${options.repo}/issues?state=all&per_page=100&page=${state.page}`;
    const response = await request(url, options);
    const items = await readPage(response, "issue");
    // Keep the previous snapshot intact until the first page is usable.
    if (!resuming && state.page === 1) fs.writeFileSync(options.outFile, "");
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
