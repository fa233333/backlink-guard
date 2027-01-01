#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { applyPolicy, parseCheckPolicy, runCheck, exitCodeForPolicy } from "./check.js";
import { renderSummary, writeReport } from "./report.js";
import { collectGitHub } from "./collect.js";
import { GuardError } from "./types.js";

const stringOption = { type: "string" } as const;

function parseOptions<T extends Record<string, typeof stringOption>>(args: string[], options: T) {
  const { values, tokens } = parseArgs({ args, options, tokens: true });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new GuardError(`--${token.name} can only be passed once`);
    seen.add(token.name);
  }
  return values;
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
  const args = process.argv.slice(3);
  if (command === "check") {
    const values = parseOptions(args, {
      config: stringOption, base: stringOption, head: stringOption,
      out: stringOption, "fail-on": stringOption, "max-unknown-ratio": stringOption,
    });
    const { config, base, head, out = "report", "fail-on": failOn } = values;
    if (!out) throw new GuardError("check --out requires a directory");
    if (failOn === "") throw new GuardError("check --fail-on requires a value");
    const ratio = values["max-unknown-ratio"];
    if (ratio === "") throw new GuardError("check --max-unknown-ratio requires a value");
    const policy = parseCheckPolicy(failOn, ratio);
    if (!config || !base || !head) throw new GuardError("check requires --config, --base, and --head");
    const report = applyPolicy(runCheck({
      configPath: path.resolve(config),
      baseDir: path.resolve(base),
      headDir: path.resolve(head),
      outDir: path.resolve(out),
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
    const values = parseOptions(args, {
      repo: stringOption, out: stringOption, limit: stringOption, state: stringOption,
    });
    const { repo, out, state } = values;
    const limit = Number(values.limit ?? "100");
    if (!repo || !out) throw new GuardError("collect requires --repo and --out");
    if (state === "") throw new GuardError("collect --state requires a file");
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
