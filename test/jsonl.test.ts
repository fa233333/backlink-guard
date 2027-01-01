import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { collectGitHub } from "../src/collect.js";
import { readJsonl } from "../src/jsonl.js";
import { tempDir } from "./temp-dir.js";

const repo = "acme/widget";
const row = { id: repo + "#1", url: "https://github.com/acme/widget/issues/1", kind: "issue", body: "" };

it("decodes UTF-8 across read boundaries and keeps the final unterminated record", () => {
  const file = path.join(tempDir("utf8"), "threads.jsonl");
  const target = "https://docs.example.org/安装";
  // Split the first character of 安装 across two 64 KiB reads.
  const record = JSON.stringify({ ...row, body: `[read](${target})` });
  const padding = " ".repeat(65535 - Buffer.byteLength(record.slice(0, record.indexOf("安"))));
  fs.writeFileSync(file, padding + record + "\r\n\r\n" + JSON.stringify({ ...row, id: repo + "#2" }));
  const result = readJsonl(file, "issues");
  expect(result.skipped).toBe(1);
  expect(result.references).toMatchObject([{ target, sourceId: "issues:acme/widget#1" }]);
});

it("reads a single record spanning several buffers without losing the following line", () => {
  const file = path.join(tempDir("long-row"), "threads.jsonl");
  const long = JSON.stringify({ ...row, url: row.url + "?q=" + "x".repeat(150_000) });
  fs.writeFileSync(file, long + "\r\n" + JSON.stringify({ ...row, body: "https://docs.example.org" }));
  expect(readJsonl(file, "issues")).toMatchObject({ skipped: 1, references: [{ target: "https://docs.example.org" }] });
});

it.each([
  ["{", "invalid JSON"],
  [JSON.stringify({ ...row, kind: "invalid" }), "unsupported kind"],
  [JSON.stringify({ ...row, body: null }), "id, url, kind, and body are required"],
])("rejects a corrupt snapshot at the same line on check and resume (%s)", async (badLine, message) => {
  const dir = tempDir("bad-row");
  const outFile = path.join(dir, "threads.jsonl");
  const stateFile = path.join(dir, "state.json");
  const snapshot = JSON.stringify(row) + "\r\n\n" + badLine;
  const state = JSON.stringify({ repo, page: 1, written: 1, complete: true });
  fs.writeFileSync(outFile, snapshot);
  fs.writeFileSync(stateFile, state);
  const fetchImpl = vi.fn<typeof fetch>();
  const error = `threads.jsonl:3: ${message}`;
  expect(() => readJsonl(outFile, "issues")).toThrow(error);
  await expect(collectGitHub({ repo, outFile, stateFile, limit: 20, fetchImpl })).rejects.toThrow(error);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(fs.readFileSync(outFile, "utf8")).toBe(snapshot);
  expect(fs.readFileSync(stateFile, "utf8")).toBe(state);
});
