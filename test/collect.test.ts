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
