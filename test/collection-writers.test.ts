import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { collectGitHub } from "../src/collect.js";
import { tempDir } from "./temp-dir.js";

function fixture() {
  const dir = tempDir("writers");
  return {
    repo: "acme/widget", limit: 10,
    outFile: path.join(dir, "threads.jsonl"),
    stateFile: path.join(dir, "state.json"),
  };
}

const page = () => Response.json([{ number: 1, comments: 0 }]);

it.each(["output", "checkpoint", "alias", "no checkpoint"])(
  "does not let a second collector overwrite the same files (%s)",
  async (overlap) => {
    const options = fixture();
    const dir = path.dirname(options.outFile);
    const first = overlap === "no checkpoint"
      ? { repo: options.repo, limit: options.limit, outFile: options.outFile }
      : options;
    const second = { ...options, stateFile: path.join(dir, "other.json") };
    if (overlap === "checkpoint") {
      second.outFile = path.join(dir, "other.jsonl");
      second.stateFile = options.stateFile;
    }
    if (overlap === "alias") {
      fs.symlinkSync(dir, path.join(dir, "alias"), "dir");
      second.outFile = path.join(dir, "alias", "threads.jsonl");
    }
    let respond!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { respond = resolve; });
    const writer = collectGitHub({ ...first, fetchImpl: () => pending });
    const fetchImpl = vi.fn(async () => Response.json([{ number: 2, comments: 0 }]));
    try {
      await expect(collectGitHub({ ...second, fetchImpl })).rejects.toThrow(/in use/i);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      respond(page());
      await writer;
    }
    expect(JSON.parse(fs.readFileSync(options.outFile, "utf8")).id).toBe("acme/widget#1");
    expect(fs.readdirSync(dir).filter((name) => name.includes("lock") || name.startsWith("other"))).toEqual([]);
  },
);

it("releases both files after a failed request", async () => {
  const options = fixture();
  await expect(collectGitHub({ ...options, fetchImpl: async () => { throw new Error("offline"); } })).rejects.toThrow("offline");
  expect(fs.readdirSync(path.dirname(options.outFile))).toEqual([]);
  expect(await collectGitHub({ ...options, fetchImpl: async () => page() })).toEqual({ written: 1, complete: true });
});

it("resumes a snapshot after the previous collector process stopped during a comment request", async () => {
  const options = fixture();
  const moduleUrl = pathToFileURL(path.resolve("dist/collect.js")).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { collectGitHub } from ${JSON.stringify(moduleUrl)};
    await collectGitHub({ ...${JSON.stringify(options)}, fetchImpl: async (url) => {
      if (url.includes("/comments")) process.exit(17);
      return Response.json([{ number: 1, comments: 1 }]);
    } });
  `], { encoding: "utf8" });
  expect(child.status, child.stderr).toBe(17);
  const fetchImpl: typeof fetch = async (url) => String(url).includes("/comments")
    ? Response.json([{ id: 42 }]) : Response.json([{ number: 1, comments: 1 }]);
  expect(await collectGitHub({ ...options, fetchImpl })).toEqual({ written: 2, complete: true });
  const lines = fs.readFileSync(options.outFile, "utf8").trim().split("\n");
  expect(lines.map((line) => JSON.parse(line).id)).toEqual(["acme/widget#1", "acme/widget#1/comment-42"]);
  expect(fs.readdirSync(path.dirname(options.outFile)).sort()).toEqual(["state.json", "threads.jsonl"]);
});

it("does not truncate an output shared through a hard link", async () => {
  const options = fixture();
  const original = path.join(path.dirname(options.outFile), "archive.jsonl");
  fs.writeFileSync(original, "preserve me");
  fs.linkSync(original, options.outFile);
  const fetchImpl = vi.fn(async () => page());
  await expect(collectGitHub({ ...options, fetchImpl })).rejects.toThrow(/hard links/);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(fs.readFileSync(original, "utf8")).toBe("preserve me");
});

it.each(["comment", "next issue page"])("preserves a snapshot without --state on a failed %s", async (stage) => {
  const { outFile, repo, limit } = fixture();
  fs.writeFileSync(outFile, "previous snapshot");
  let requests = 0;
  const fetchImpl: typeof fetch = async () => {
    if (++requests === 1) {
      const headers = { link: '<https://api.github.com/page/2>; rel="next"' };
      return Response.json([{ number: 1, comments: stage === "comment" ? 1 : 0 }], { headers });
    }
    return new Response(null, { status: 502 });
  };
  await expect(collectGitHub({ outFile, repo, limit, fetchImpl })).rejects.toThrow("502");
  expect(requests).toBe(2);
  expect(fs.readFileSync(outFile, "utf8")).toBe("previous snapshot");
  expect(fs.readdirSync(path.dirname(outFile))).toEqual(["threads.jsonl"]);
});

it("publishes only the requested records at a deliberate limit without --state", async () => {
  const { outFile, repo } = fixture();
  fs.writeFileSync(outFile, "previous snapshot");
  const fetchImpl: typeof fetch = async (url) => {
    expect(fs.readFileSync(outFile, "utf8")).toBe("previous snapshot");
    if (String(url).includes("/comments")) return Response.json([{ id: 23 }, { id: 24 }]);
    return Response.json([{ number: 17, comments: 2 }]);
  };
  expect(await collectGitHub({ outFile, repo, limit: 2, fetchImpl })).toEqual({ written: 2, complete: false });
  const lines = fs.readFileSync(outFile, "utf8").trim().split("\n");
  expect(lines.map((line) => JSON.parse(line).id)).toEqual(["acme/widget#17", "acme/widget#17/comment-23"]);
  expect(fs.readdirSync(path.dirname(outFile))).toEqual(["threads.jsonl"]);
});

it.each([true, false])("preserves external updates during an uncheckpointed run (existing file: %s)", async (exists) => {
  const { outFile, repo, limit } = fixture();
  if (exists) fs.writeFileSync(outFile, "old");
  const fetchImpl = async () => {
    fs.writeFileSync(outFile, "updated during the request");
    return page();
  };
  await expect(collectGitHub({ outFile, repo, limit, fetchImpl })).rejects.toThrow(/changed while collecting/);
  expect(fs.readFileSync(outFile, "utf8")).toBe("updated during the request");
  expect(fs.readdirSync(path.dirname(outFile))).toEqual(["threads.jsonl"]);
});
