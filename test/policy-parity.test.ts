import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const demo = path.resolve("examples/demo");
const config = path.join(demo, "config.json");
const base = path.join(demo, "base");
const head = path.join(demo, "head");

it.each([
  ["new,unknown", "0", 1, 3],
  ["", String(1 / 7), 0, 0],
  ["", "0.14", 1, 1],
  ["", "1.01", 2, 0],
] as const)("matches CLI and Action for policy %s and ratio %s", (policy, ratio, code, count) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "guard-policy-"));
  try {
    const args = ["check", "--config", config, "--base", base, "--head", head,
      "--out", "cli", "--max-unknown-ratio", ratio];
    if (policy) args.push("--fail-on", policy);
    const cli = spawnSync(process.execPath, [path.resolve("dist/cli.js"), ...args], { cwd });
    const summary = path.join(cwd, "summary.md");
    const action = spawnSync(process.execPath, [path.resolve("dist/action.js")], {
      cwd,
      env: {
        INPUT_BASE: base, INPUT_HEAD: head, INPUT_CONFIG: config,
        "INPUT_FAIL-ON": policy, "INPUT_MAX-UNKNOWN-RATIO": ratio,
        GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: path.join(cwd, "outputs"),
      },
    });
    expect(cli.status).toBe(code);
    expect(action.status).toBe(code);
    if (code === 2) {
      for (const run of [cli, action]) expect(run.stderr.toString()).toContain("max-unknown-ratio");
      return;
    }
    const read = (dir: string) => JSON.parse(fs.readFileSync(path.join(cwd, dir, "report.json"), "utf8"));
    const left = read("cli");
    const right = read("backlink-guard-report");
    expect(left.coverage.scope.unknownRatio).toBe(1 / 7);
    expect(right.coverage).toEqual(left.coverage);
    expect(right.policy).toEqual(left.policy);
    expect(left.policy.failures).toHaveLength(count);
    expect(fs.readFileSync(summary, "utf8")).toContain("## Scope");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);
