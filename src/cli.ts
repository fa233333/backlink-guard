#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import { runCheck, exitCodeFor, parseFailOn } from "./check.js";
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

async function main(): Promise<void> {
  const command = process.argv[2];
  const args = process.argv.slice(3);
  if (command === "check") {
    const values = parseOptions(args, {
      config: stringOption, base: stringOption, head: stringOption,
      out: stringOption, "fail-on": stringOption,
    });
    const { config, base, head, out = "report", "fail-on": failOn } = values;
    if (!out) throw new GuardError("check --out requires a directory");
    if (failOn === "") throw new GuardError('check --fail-on requires "new"');
    const failOnNew = parseFailOn(failOn);
    if (!config || !base || !head) throw new GuardError("check requires --config, --base, and --head");
    const report = runCheck({
      configPath: path.resolve(config),
      baseDir: path.resolve(base),
      headDir: path.resolve(head),
      outDir: path.resolve(out),
    });
    const written = writeReport(report, path.resolve(out));
    console.log(renderSummary(report));
    console.log(`Wrote ${written.jsonPath}`);
    process.exit(exitCodeFor(report, failOnNew));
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
