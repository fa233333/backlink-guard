import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./temp-dir.js";

const root = path.resolve(".");
const demo = path.join(root, "examples/demo");

function check(args: string[], head = "head", config = path.join(demo, "config.json")) {
  return spawnSync(process.execPath, [
    path.join(root, "dist/cli.js"), "check",
    "--config", config, "--base", path.join(demo, "base"), "--head", path.join(demo, head),
    "--out", "report", ...args,
  ], { cwd: tempDir("cli"), encoding: "utf8" });
}

describe("cli exit codes", () => {
  it.for([
    ["--state"], ["--state", ""], ["--staet", "state.json"],
    ["--state", "old.json", "--state=new.json"], ["--out", "other.jsonl"],
    ["--repo", "other/name"], ["--limit", "5", "--limit", "10"],
  ])(
    "rejects invalid collection arguments %j before truncating the snapshot",
    (args) => {
      const dir = tempDir("cli");
      const out = path.join(dir, "threads.jsonl");
      fs.writeFileSync(out, "preserve me");
      const result = spawnSync(process.execPath, [
        "--import=data:text/javascript,globalThis.fetch=async()=>Response.json([])",
        path.join(root, "dist/cli.js"), "collect", "--repo", "acme/widget", "--out", out, ...args,
      ], { cwd: dir, encoding: "utf8" });
      expect(result.status).toBe(2);
      expect(fs.readFileSync(out, "utf8")).toBe("preserve me");
      expect(result.stderr).toContain(args[0]);
      expect(fs.readdirSync(dir)).toEqual(["threads.jsonl"]);
    },
  );

  it("rejects repeated check options before overwriting the first value", () => {
    const result = check(["--fail-on", "new", "--fail-on=new"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--fail-on can only be passed once");
  });

  it("returns 1 when --fail-on new finds new failures", () => {
    const result = check(["--fail-on", "new"]);
    expect(result.status).toBe(1);
  });

  it("returns 0 when the fixed build has no new failures", () => {
    const result = check(["--fail-on", "new"], "head-fixed");
    expect(result.status).toBe(0);
  });

  it("returns 2 when the config is missing", () => {
    const result = check([], "head", "missing.json");
    expect(result.status).toBe(2);
  });

  it("returns 2 when --fail-on is not new", () => {
    const result = check(["--fail-on", "yes"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('fail-on must be "new" or empty');
  });

  it("returns 2 when the Action fail-on input is not new", () => {
    const result = spawnSync(process.execPath, [path.join(root, "dist/action.js")], {
      cwd: tempDir("action"),
      encoding: "utf8",
      env: {
        INPUT_BASE: path.join(demo, "base"),
        INPUT_HEAD: path.join(demo, "head"),
        INPUT_CONFIG: path.join(demo, "config.json"),
        "INPUT_FAIL-ON": "true",
      },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('fail-on must be "new" or empty');
  });
});
