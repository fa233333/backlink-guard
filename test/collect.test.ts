import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { collectGitHub } from "../src/collect.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-collector-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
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
