#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyPolicy, parseCheckPolicy, runCheck, exitCodeForPolicy } from "./check.js";
import { renderSummary, writeReport } from "./report.js";
import { collectGitHub } from "./collect.js";
import { GuardError } from "./types.js";

function arg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function flagCount(flag: string): number {
  return process.argv.filter((value) => value === flag).length;
}

function requiredFlagValue(flag: string, missingMessage: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new GuardError(missingMessage);
  return value;
}

function fail(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  const token = process.env.GITHUB_TOKEN;
  console.error(token ? message.replaceAll(token, "[redacted]") : message);
  process.exit(2);
}

function printVersion(): void {
  const packagePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  const parsed = JSON.parse(fs.readFileSync(packagePath, "utf8")) as { version?: unknown };
  if (typeof parsed.version !== "string") throw new GuardError("package.json version is missing");
  console.log(parsed.version);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "--version") {
    printVersion();
    process.exit(0);
  }
  if (command === "check") {
    const failOn = requiredFlagValue("--fail-on", "check --fail-on requires a value");
    if (flagCount("--max-unknown-ratio") > 1) {
      throw new GuardError("check --max-unknown-ratio can only be passed once");
    }
    const maxUnknownRatio = requiredFlagValue("--max-unknown-ratio", "check --max-unknown-ratio requires a value");
    const policy = parseCheckPolicy(failOn, maxUnknownRatio);
    const config = arg("--config");
    const base = arg("--base");
    const head = arg("--head");
    const out = arg("--out") ?? "report";
    if (!config || !base || !head) throw new GuardError("check requires --config, --base, and --head");
    const report = applyPolicy(runCheck({
      configPath: path.resolve(config),
      baseDir: path.resolve(base),
      headDir: path.resolve(head),
    }), policy);
    const written = writeReport(report, path.resolve(out));
    console.log(renderSummary(report));
    console.log(`Wrote ${written.jsonPath}`);
    const exitCode = exitCodeForPolicy(report, policy);
    if (exitCode === 1) {
      for (const reason of report.policy.failures) console.error(reason);
    }
    process.exit(exitCode);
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
