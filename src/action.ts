import fs from "node:fs";
import path from "node:path";
import { applyPolicy, exitCodeForPolicy, parseCheckPolicy, runCheck } from "./check.js";
import { renderStepSummary, renderSummary, writeReport } from "./report.js";

function input(name: string): string {
  return process.env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "";
}

function setOutput(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (file) fs.appendFileSync(file, `${name}=${value}\n`);
}

async function main(): Promise<void> {
  const base = input("base");
  const head = input("head");
  const config = input("config");
  const failOn = input("fail-on");
  const maxUnknownRatio = input("max-unknown-ratio");
  if (!base || !head || !config) {
    console.error("base, head, and config are required");
    process.exit(2);
  }
  const policy = parseCheckPolicy(failOn, maxUnknownRatio);
  const out = path.resolve("backlink-guard-report");
  const report = applyPolicy(runCheck({ configPath: path.resolve(config), baseDir: path.resolve(base), headDir: path.resolve(head), outDir: out }), policy);
  const written = writeReport(report, out);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) fs.appendFileSync(summary, renderStepSummary(report, written.markdownPath));
  console.log(renderSummary(report));
  setOutput("new-failures", String(report.summary.newFailures));
  setOutput("unknown", String(report.summary.unknown));
  setOutput("report-path", written.jsonPath);
  const exitCode = exitCodeForPolicy(report, policy);
  if (exitCode === 1) {
    for (const reason of report.policy.failures) console.error(reason);
  }
  process.exit(exitCode);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
});
