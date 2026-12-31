import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const root = path.resolve(".");

function cli(args: string[]) {
  return spawnSync(process.execPath, ["dist/cli.js", ...args], { cwd: root, encoding: "utf8" });
}

describe("cli exit codes", () => {
  it.for([["--state"], ["--state", ""], ["--staet", "state.json"]])(
    "rejects invalid collection arguments %j before truncating the snapshot",
    (args) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-cli-"));
      onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
      const out = path.join(dir, "threads.jsonl");
      fs.writeFileSync(out, "preserve me");
      const result = spawnSync(process.execPath, [
        "--import=data:text/javascript,globalThis.fetch=undefined",
        path.join(root, "dist/cli.js"), "collect", "--repo", "acme/widget", "--out", out, ...args,
      ], { cwd: dir, encoding: "utf8" });
      expect(result.status).toBe(2);
      expect(fs.readFileSync(out, "utf8")).toBe("preserve me");
      expect(result.stderr).toContain(args[0]);
    },
  );

  it("returns 1 when --fail-on new finds new failures", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-new", "--fail-on", "new"]);
    expect(result.status).toBe(1);
  });

  it("returns 0 when the fixed build has no new failures", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head-fixed", "--out", "report/cli-fixed", "--fail-on", "new"]);
    expect(result.status).toBe(0);
  });

  it("returns 0 by default even when the demo has new failures", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-default"]);
    expect(result.status).toBe(0);
  });

  it("returns 2 when the config is missing", () => {
    const result = cli(["check", "--config", "missing.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-missing"]);
    expect(result.status).toBe(2);
  });

  it("returns 2 when --fail-on is not a known policy", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-bad-failon", "--fail-on", "yes"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("fail-on must be a comma-separated list");
  });

  it("returns 2 when --fail-on is missing a value", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-failon-missing", "--fail-on"]);
    expect(result.status).toBe(2);
  });

  it.each([
    ["--max-unknown-ratio", "-0.1"],
    ["--max-unknown-ratio", "1.01"],
    ["--max-unknown-ratio", "10%"],
    ["--max-unknown-ratio", "NaN"],
    ["--max-unknown-ratio", "Infinity"],
    ["--max-unknown-ratio", "1e-1"],
    ["--max-unknown-ratio"],
    ["--max-unknown-ratio", "--fail-on", "new"],
    ["--max-unknown-ratio", "0.2", "--max-unknown-ratio", "0.3"],
  ].map((args) => ({ args })))("returns 2 for invalid ratio flags $args", ({ args }) => {
    const base = ["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-bad-ratio"];
    expect(cli([...base, ...args]).status).toBe(2);
  });

  it("returns 2 when the Action fail-on input is not a known policy", () => {
    const result = spawnSync(process.execPath, ["dist/action.js"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        INPUT_BASE: "examples/demo/base",
        INPUT_HEAD: "examples/demo/head",
        INPUT_CONFIG: "examples/demo/config.json",
        "INPUT_FAIL-ON": "true",
      },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("fail-on must be a comma-separated list");
  });

  it("fails the Action on new unknown results and writes outputs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-action-"));
    const summary = path.join(dir, "summary.md");
    const output = path.join(dir, "output.txt");
    fs.writeFileSync(summary, "");
    fs.writeFileSync(output, "");
    const result = spawnSync(process.execPath, ["dist/action.js"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        INPUT_BASE: "examples/demo/base",
        INPUT_HEAD: "examples/demo/head-fixed",
        INPUT_CONFIG: "examples/demo/config.json",
        "INPUT_FAIL-ON": "new,new-unknown",
        "INPUT_MAX-UNKNOWN-RATIO": "",
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_OUTPUT: output,
      },
    });
    expect(result.status).toBe(1);
    expect(fs.existsSync(path.join(root, "backlink-guard-report", "report.json"))).toBe(true);
    expect(fs.readFileSync(summary, "utf8")).toContain("## Scope");
    const written = fs.readFileSync(output, "utf8");
    expect(written).toContain("unknown=1");
    expect(written).toContain("new-failures=0");
    expect(result.stderr).toContain("fail-on new-unknown");
    const action = fs.readFileSync(path.join(root, "action.yml"), "utf8");
    expect(action).toContain("INPUT_FAIL-ON:");
    expect(action).toContain("INPUT_MAX-UNKNOWN-RATIO:");
    expect(action).toContain("max-unknown-ratio:");
  });
});
