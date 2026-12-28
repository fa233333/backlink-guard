#!/usr/bin/env node
import path from "node:path";
import { runCheck, exitCodeFor, parseFailOn } from "./check.js";
import { renderSummary, writeReport } from "./report.js";
import { collectGitHub } from "./collect.js";
import { GuardError } from "./types.js";

function arg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function fail(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  const token = process.env.GITHUB_TOKEN;
  console.error(token ? message.replaceAll(token, "[redacted]") : message);
  process.exit(2);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "check") {
    const config = arg("--config");
    const base = arg("--base");
    const head = arg("--head");
    const out = arg("--out") ?? "report";
    const failOnIndex = process.argv.indexOf("--fail-on");
    const failOn = failOnIndex === -1 ? undefined : process.argv[failOnIndex + 1];
    if (failOnIndex !== -1 && (!failOn || failOn.startsWith("--"))) {
      throw new GuardError('check --fail-on requires "new"');
    }
    const failOnNew = parseFailOn(failOn);
    if (!config || !base || !head) throw new GuardError("check requires --config, --base, and --head");
    const report = runCheck({
      configPath: path.resolve(config),
      baseDir: path.resolve(base),
      headDir: path.resolve(head),
    });
    const written = writeReport(report, path.resolve(out));
    console.log(renderSummary(report));
    console.log(`Wrote ${written.jsonPath}`);
    process.exit(exitCodeFor(report, failOnNew));
  }
  if (command === "collect") {
    const repo = arg("--repo");
    const out = arg("--out");
    const limit = Number(arg("--limit") ?? "100");
    const state = arg("--state");
    if (!repo || !out) throw new GuardError("collect requires --repo and --out");
    if (!Number.isInteger(limit) || limit < 1) throw new GuardError("collect --limit must be a positive integer");
    const result = await collectGitHub({
      repo,
      outFile: path.resolve(out),
      limit,
      ...(state ? { stateFile: path.resolve(state) } : {}),
      ...(process.env.GITHUB_TOKEN ? { token: process.env.GITHUB_TOKEN } : {}),
    });
    console.log(`Collected ${result.written} records`);
    process.exit(result.complete ? 0 : 2);
  }
  throw new GuardError("Usage: backlink-guard check|collect");
}

main().catch(fail);
