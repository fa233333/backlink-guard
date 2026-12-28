import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(".");

function cli(args: string[]) {
  return spawnSync(process.execPath, ["dist/cli.js", ...args], { cwd: root, encoding: "utf8" });
}

describe("cli exit codes", () => {
  it("returns 1 when --fail-on new finds new failures", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-new", "--fail-on", "new"]);
    expect(result.status).toBe(1);
  });

  it("returns 0 when the fixed build has no new failures", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head-fixed", "--out", "report/cli-fixed", "--fail-on", "new"]);
    expect(result.status).toBe(0);
  });

  it("returns 2 when the config is missing", () => {
    const result = cli(["check", "--config", "missing.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-missing"]);
    expect(result.status).toBe(2);
  });

  it("returns 2 when --fail-on is not new", () => {
    const result = cli(["check", "--config", "examples/demo/config.json", "--base", "examples/demo/base", "--head", "examples/demo/head", "--out", "report/cli-bad-failon", "--fail-on", "yes"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('fail-on must be "new" or empty');
  });

  it("returns 2 when the Action fail-on input is not new", () => {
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
    expect(result.stderr).toContain('fail-on must be "new" or empty');
  });
});
