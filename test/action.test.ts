import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-action-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runAction(dir: string, config: string, head: string, failOn: string) {
  const output = path.join(dir, "outputs");
  const summary = path.join(dir, "summary.md");
  const result = spawnSync(process.execPath, [path.resolve("dist/action.js")], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      INPUT_BASE: path.resolve("examples/demo/base"),
      INPUT_HEAD: path.resolve("examples/demo", head),
      INPUT_CONFIG: config,
      "INPUT_FAIL-ON": failOn,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
    },
  });
  const reportDir = path.join(dir, "backlink-guard-report");
  const jsonPath = path.join(reportDir, "report.json");
  const report = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  expect(result.stderr).toBe(report.policy.failures.map((reason: string) => reason + "\n").join(""));
  expect(fs.readFileSync(output, "utf8")).toBe(
    `new-failures=${report.summary.newFailures}\nunknown=${report.summary.unknown}\nreport-path=${jsonPath}\n`,
  );
  return {
    status: result.status,
    count: report.summary.newFailures,
    summary: fs.readFileSync(summary, "utf8"),
    markdown: fs.readFileSync(path.join(reportDir, "report.md"), "utf8"),
  };
}

describe("GitHub Action reports", () => {
  it.each([
    ["head", "new", 1, 3],
    ["head-fixed", "new", 0, 0],
    ["head", "", 0, 3],
  ] as const)("writes the full report and outputs before exiting for %s with policy '%s'", (head, policy, code, count) => {
    const result = runAction(workspace(), path.resolve("examples/demo/config.json"), head, policy);
    expect(result.status).toBe(code);
    expect(result.count).toBe(count);
    expect(result.summary).toBe(result.markdown);
  });

  it("keeps the complete files when the UTF-8 summary would exceed the step limit", () => {
    const dir = workspace();
    const config = path.join(dir, "config.json");
    const site = "https://docs.example.org/widget/";
    fs.writeFileSync(config, JSON.stringify({ site, sources: [{ type: "jsonl", id: "issues", file: "issues.jsonl" }] }));
    fs.writeFileSync(path.join(dir, "issues.jsonl"), JSON.stringify({
      id: "文".repeat(350_000) + "last", url: "https://example.org/1", kind: "issue", body: site + "install/",
    }));
    const result = runAction(dir, config, "head", "new");
    expect(result.status).toBe(1);
    expect(result.count).toBe(1);
    expect(result.markdown.length).toBeLessThan(1024 * 1024);
    expect(Buffer.byteLength(result.markdown)).toBeGreaterThan(1024 * 1024);
    expect(result.markdown).toContain("last:1:1");
    expect(Buffer.byteLength(result.summary)).toBeLessThanOrEqual(1024 * 1024);
    expect(result.summary).toContain("New failures: 1");
    expect(result.summary).toContain("## Scope");
    expect(result.summary).toContain("Failure: fail\\-on new");
    expect(result.summary).toContain("/install/");
    expect(result.summary).toContain("backlink-guard-report/report.md");
  });
});
