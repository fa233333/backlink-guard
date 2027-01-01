import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "./temp-dir.js";
import { collectGitHub } from "../src/collect.js";

function fixture() {
  const dir = tempDir("collector");
  return {
    repo: "acme/widget",
    outFile: path.join(dir, "threads.jsonl"),
    stateFile: path.join(dir, "state.json"),
    limit: 10,
    fetchImpl: async (input: Parameters<typeof fetch>[0]) =>
      Response.json(String(input).includes("/comments") ? [] : [{ number: 2 }]),
  };
}

function ids(file: string) {
  return fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line).id);
}

describe("collection checkpoints", () => {
  it.each(["acme/widget?tab=code", "acme/widget#1", "acme/..", "acme/widget\\extra", "acme/%2f"])(
    "rejects repository names that change the GitHub API path (%s)",
    async (repo) => {
      const options = fixture();
      const fetchImpl = vi.fn<typeof fetch>();
      fs.writeFileSync(options.outFile, "previous snapshot");
      await expect(collectGitHub({ ...options, repo, fetchImpl })).rejects.toThrow(/owner\/name/);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(fs.readFileSync(options.outFile, "utf8")).toBe("previous snapshot");
    },
  );

  it("separates the first appended record even without a final newline", async () => {
    const options = fixture();
    const first = { id: "acme/widget#1", url: "https://github.com/acme/widget/issues/1", kind: "issue", body: "" };
    fs.writeFileSync(options.outFile, JSON.stringify(first));
    fs.writeFileSync(options.stateFile, JSON.stringify({ page: 2, written: 1 }));
    await collectGitHub(options);
    expect(ids(options.outFile)).toEqual(["acme/widget#1", "acme/widget#2"]);
  });

  it("rejects an output path reused as the state file before writing", async () => {
    const options = fixture();
    await expect(collectGitHub({ ...options, stateFile: options.outFile })).rejects.toThrow(/different/);
    expect(fs.existsSync(options.outFile)).toBe(false);
  });

  it("creates the checkpoint directory and rejects a truncated snapshot on resume", async () => {
    const options = fixture();
    options.stateFile = path.join(path.dirname(options.outFile), "cache", "state.json");
    await collectGitHub(options);
    expect(JSON.parse(fs.readFileSync(options.stateFile, "utf8")).written).toBe(1);
    fs.writeFileSync(options.outFile, "");
    await expect(collectGitHub(options)).rejects.toThrow(/fewer records/);
    expect(fs.readFileSync(options.outFile, "utf8")).toBe("");
  });

  it("keeps the checkpoint on the first empty page when a collection is already complete", async () => {
    const options = fixture();
    const fetchImpl: typeof fetch = async () => Response.json([]);
    for (let run = 0; run < 2; run++) {
      expect(await collectGitHub({ ...options, fetchImpl })).toEqual({ written: 0, complete: true });
      expect(JSON.parse(fs.readFileSync(options.stateFile, "utf8")).page).toBe(1);
    }
  });

  it("follows next links on short pages of both issues and comments", async () => {
    const options = fixture();
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const next = { headers: { link: `<${url.origin}${url.pathname}?page=2>; rel="next"` } };
      const first = url.searchParams.get("page") === "1";
      if (url.pathname.endsWith("/2/comments")) return Response.json([]);
      if (url.pathname.endsWith("/1/comments")) {
        return first ? Response.json([{ id: 10 }], next) : Response.json([{ id: 11 }]);
      }
      return first ? Response.json([{ number: 1 }], next) : Response.json([{ number: 2 }]);
    };
    const result = await collectGitHub({ ...options, fetchImpl });
    expect(result).toEqual({ written: 4, complete: true });
    expect(ids(options.outFile)).toEqual([
      "acme/widget#1", "acme/widget#1/comment-10", "acme/widget#1/comment-11", "acme/widget#2",
    ]);
  });
});

describe("GitHub page handling", () => {
  it.each([
    ["permission denied", () => new Response("denied", { status: 403 })],
    ["invalid JSON", () => new Response("PRIVATE-RESPONSE")],
    ["object instead of list", () => Response.json({ message: "PRIVATE-RESPONSE" })],
    ["issue without a number", () => Response.json([{ html_url: "PRIVATE-RESPONSE" }])],
    ["invalid body", () => Response.json([{ number: 2, body: {} }])],
  ] as const)("preserves the previous snapshot on a failed first page (%s)", async (_, response) => {
    const options = fixture();
    fs.writeFileSync(options.outFile, "previous snapshot");
    await expect(collectGitHub({ ...options, fetchImpl: async () => response() }))
      .rejects.toThrow(/^GitHub (request failed|returned invalid)/);
    expect(fs.readFileSync(options.outFile, "utf8")).toBe("previous snapshot");
    expect(fs.existsSync(options.stateFile)).toBe(false);
  });

  it("keeps an interrupted issue resumable when the comment page is invalid", async () => {
    const options = fixture();
    const fetchImpl: typeof fetch = async (input) => String(input).includes("/comments")
      ? Response.json([{ body: "missing id", html_url: "https://example.org" }])
      : Response.json([{ number: 2 }]);
    await expect(collectGitHub({ ...options, fetchImpl })).rejects.toThrow(/invalid comment/);
    expect(ids(options.outFile)).toEqual(["acme/widget#2"]);
    const retry: typeof fetch = async (input) => String(input).includes("/comments")
      ? Response.json([{ id: 5 }]) : Response.json([{ number: 2 }]);
    await collectGitHub({ ...options, fetchImpl: retry });
    expect(ids(options.outFile)).toEqual(["acme/widget#2", "acme/widget#2/comment-5"]);
  });

  it("does not request empty comment lists and completes at the exact limit", async () => {
    const options = fixture();
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      if (String(input).includes("/comments")) return Response.json([]);
      return Response.json([{ number: 1, comments: 0 }, { number: 2, comments: 0 }]);
    };
    const result = await collectGitHub({ ...options, fetchImpl, limit: 2 });
    expect(calls).toHaveLength(1);
    expect(result).toEqual({ written: 2, complete: true });
  });
});

describe("resume identity and consistency", () => {
  it("binds new checkpoints to a repository before any records exist", async () => {
    const options = fixture();
    await collectGitHub({ ...options, fetchImpl: async () => Response.json([]) });
    const previous = fs.readFileSync(options.stateFile, "utf8");
    expect(JSON.parse(previous).repo).toBe("acme/widget");
    await expect(collectGitHub({ ...options, repo: "acme/another" })).rejects.toThrow(/different repository/);
    expect(fs.readFileSync(options.stateFile, "utf8")).toBe(previous);
    expect(fs.readFileSync(options.outFile, "utf8")).toBe("");
  });

  it("checks the repository of a legacy snapshot before resuming", async () => {
    const options = fixture();
    const row = { id: "other/project#1", url: "https://github.com/other/project/issues/1", kind: "issue", body: "" };
    fs.writeFileSync(options.outFile, JSON.stringify(row));
    fs.writeFileSync(options.stateFile, JSON.stringify({ page: 2, written: 1 }));
    await expect(collectGitHub(options)).rejects.toThrow(/different repository/);
    expect(ids(options.outFile)).toEqual(["other/project#1"]);
  });

  it("recovers an appended record ahead of the checkpoint without duplicating it", async () => {
    const options = fixture();
    await collectGitHub({ ...options, limit: 1, repo: "Acme/Widget" });
    fs.writeFileSync(options.stateFile, JSON.stringify({ page: 1, written: 0, repo: "Acme/Widget" }));
    const result = await collectGitHub(options);
    expect(result).toEqual({ written: 1, complete: true });
    expect(ids(options.outFile)).toEqual(["Acme/Widget#2"]);
  });

  it("rejects output and state that alias through their parent directory", async () => {
    const options = fixture();
    const dir = path.dirname(options.outFile);
    const alias = path.join(dir, "alias");
    fs.symlinkSync(dir, alias, "dir");
    options.stateFile = path.join(alias, path.basename(options.outFile));
    await expect(collectGitHub(options)).rejects.toThrow(/different files/);
    expect(fs.existsSync(options.outFile)).toBe(false);
  });

  it("does not leave a partially rewritten checkpoint when a save is interrupted", async () => {
    const options = fixture();
    await collectGitHub({ ...options, limit: 1 });
    const saved = fs.readFileSync(options.stateFile, "utf8");
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("write interrupted"); });
    try {
      await expect(collectGitHub(options)).rejects.toThrow("write interrupted");
    } finally {
      rename.mockRestore();
    }
    expect(fs.readFileSync(options.stateFile, "utf8")).toBe(saved);
    expect(fs.readdirSync(path.dirname(options.outFile)).sort()).toEqual(["state.json", "threads.jsonl"]);
    expect(await collectGitHub(options)).toEqual({ written: 1, complete: true });
  });
});

describe("limits and retries", () => {
  it("remembers completion when the last issue exactly filled the limit", async () => {
    const options = { ...fixture(), limit: 1, fetchImpl: async () => Response.json([{ number: 1, comments: 0 }]) };
    expect(await collectGitHub(options)).toEqual({ written: 1, complete: true });
    expect(await collectGitHub(options)).toEqual({ written: 1, complete: true });
  });

  it.each([
    [{ "retry-after": "7" }, 7000],
    [{ "retry-after": "Fri, 01 Jan 2027 00:00:20 GMT" }, 20000],
    [{ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1798761630" }, 30000],
  ] as const)("honors GitHub timing headers %j before retrying", async (headers, delay) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T00:00:00Z"));
    onTestFinished(() => clock.mockRestore());
    const sleep = vi.fn(async (_ms: number) => {});
    let calls = 0;
    const fetchImpl: typeof fetch = async () => ++calls === 1
      ? new Response(null, { status: 403, headers }) : Response.json([]);
    await collectGitHub({ ...fixture(), sleep, fetchImpl });
    expect(sleep.mock.calls).toEqual([[delay]]);
    expect(calls).toBe(2);
  });

  it("retries only the affected comment page on secondary limits without retry headers", async () => {
    const options = fixture();
    const calls: string[] = [];
    const delays: number[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (!url.includes("/comments")) return Response.json([{ number: 1, comments: 1 }]);
      if (calls.length <= 3) {
        return Response.json(
          { message: "You have exceeded a secondary rate limit. Please wait before trying again." },
          { status: 403, headers: { "x-ratelimit-remaining": "103" } },
        );
      }
      return Response.json([{ id: 42 }]);
    };
    const result = await collectGitHub({ ...options, fetchImpl, sleep: async (ms) => { delays.push(ms); } });
    expect(result).toEqual({ written: 2, complete: true });
    expect(delays).toEqual([60_000, 120_000]);
    expect(calls).toHaveLength(4);
    expect(new Set(calls.slice(1)).size).toBe(1);
    expect(ids(options.outFile)).toEqual(["acme/widget#1", "acme/widget#1/comment-42"]);
  });

  it("returns ordinary permission errors immediately without exposing the response body", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const fetchImpl = vi.fn(async () => Response.json({
      message: "Resource not accessible by integration",
      details: "PRIVATE. You have exceeded a secondary rate limit.",
    }, { status: 403 }));
    await expect(collectGitHub({ ...fixture(), fetchImpl, sleep })).rejects.toThrow(/^GitHub request failed with 403$/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("does not sleep again after the last rate-limited response", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 429 }));
    const delays: number[] = [];
    const sleep = async (ms: number) => { delays.push(ms); };
    await expect(collectGitHub({ ...fixture(), sleep, fetchImpl })).rejects.toThrow(/retries exhausted/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([60000, 120000]);
  });
});
