import fs from "node:fs";
import path from "node:path";
import { reportUrl } from "./paths.js";
import type { Finding, Report } from "./types.js";

function escapeMarkdown(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/[\\`*_{}[\]()#+\-.!|<>]/g, "\\$&");
}

function publicFinding(finding: Finding): Finding {
  return {
    ...finding,
    target: stripQuery(finding.target),
    suggestion: finding.suggestion,
  };
}

export function stripQuery(value: string): string {
  try {
    if (value.startsWith("//")) return reportUrl("https:" + value).slice("https:".length);
    return reportUrl(value);
  } catch {
    // JSONL sources can also be relative paths. A question mark in an anchor is data.
    const [path] = value.split("#", 1);
    return path?.includes("?") ? value.replace(/\?[^#]*/, "") : value;
  }
}

function formatUnknownRatio(ratio: number | null): string {
  if (ratio === null) return "n/a";
  return `${(ratio * 100).toFixed(2)}%`;
}

function formatPolicy(report: Report): string {
  if (report.policy.failOn.length === 0 && report.policy.maxUnknownRatio === null) return "report only";
  const parts: string[] = [];
  parts.push(report.policy.failOn.length === 0 ? "report only" : report.policy.failOn.join(","));
  if (report.policy.maxUnknownRatio !== null) parts.push(`max-unknown-ratio ${report.policy.maxUnknownRatio}`);
  return parts.join("; ");
}

function summaryLines(report: Report): string[] {
  const scope = report.coverage.scope;
  return [
    "# BacklinkGuard report",
    "",
    report.summary.empty ? "未收录引用" : `References: ${report.summary.references}`,
    "",
    `- Unique targets: ${report.summary.uniqueTargets}`,
    `- Configured sources: ${scope.configuredSources}; sources with checked references: ${scope.activeSources}`,
    `- New failures: ${report.summary.newFailures}`,
    `- New failure targets: ${report.summary.newFailureTargets}`,
    `- Historical: ${report.summary.historical}`,
    `- Fixed: ${report.summary.fixed}`,
    `- Compatible: ${report.summary.compatible}`,
    `- Unknown: ${report.summary.unknown}`,
    "",
  ];
}

export function renderStepSummary(report: Report, markdownPath: string): string {
  const limit = 1024 * 1024;
  if (fs.statSync(markdownPath).size <= limit) return fs.readFileSync(markdownPath, "utf8");

  const header = summaryLines(report);
  header.push("## Scope", "", `- Unknown ratio: ${formatUnknownRatio(report.coverage.scope.unknownRatio)}`);
  header.push(`- Policy: ${escapeMarkdown(formatPolicy(report))}`);
  for (const failure of report.policy.failures) header.push(`- Failure: ${escapeMarkdown(failure)}`);
  header.push("", "The full report exceeds the GitHub step summary limit. See `backlink-guard-report/report.md` in the runner workspace.", "");
  if (report.summary.newFailureTargets) header.push("## New failure targets (limited by summary size)", "");
  const intro = header.join("\n") + "\n";
  const lines = [intro];
  let remaining = limit - Buffer.byteLength(intro);
  for (const finding of report.findings) {
    if (finding.verdict !== "new-failure") continue;
    const line = `- ${escapeMarkdown(stripQuery(finding.target))} (${finding.head.state})\n`;
    const size = Buffer.byteLength(line);
    if (size > remaining) continue;
    lines.push(line);
    remaining -= size;
  }
  return lines.join("");
}

export function renderMarkdown(report: Report): string {
  const scope = report.coverage.scope;
  const lines = [
    ...summaryLines(report),
    "## Scope",
    "",
    "This report only covers the sources provided in the config. It does not measure how many external links exist elsewhere.",
    "",
    `- Site: ${escapeMarkdown(scope.site)}`,
    `- Base indexed HTML file paths: ${scope.baseFiles}`,
    `- Head indexed HTML file paths: ${scope.headFiles}`,
    `- Extracted: ${scope.extracted}`,
    `- Checked: ${scope.checked}`,
    `- Out of scope: ${scope.outOfScope}`,
    `- Duplicates: ${scope.duplicates}`,
    `- Unknown: ${report.summary.unknown}`,
    `- Unknown ratio: ${formatUnknownRatio(scope.unknownRatio)}`,
    `- Valid to unknown: ${scope.validToUnknown}`,
    `- Broken to unknown: ${scope.brokenToUnknown}`,
    `- Base unknown: ${scope.baseUnknown}`,
    `- Policy: ${escapeMarkdown(formatPolicy(report))}`,
  ];
  if (report.summary.empty) lines.push("- No references were checked.");
  if (report.summary.unknown > 0) lines.push("- Unverified references are not confirmed to be working.");
  for (const failure of report.policy.failures) lines.push(`- Failure: ${escapeMarkdown(failure)}`);
  lines.push("", "## Coverage", "");
  for (const source of report.coverage.sources) {
    lines.push(`- ${escapeMarkdown(source.id)} (${escapeMarkdown(source.type)}): ${source.references} references, ${source.skipped} skipped, ${escapeMarkdown(source.location)}`);
    lines.push(`  - checked: ${source.checked}, out of scope: ${source.outOfScope}, duplicates: ${source.duplicates}`);
  }
  lines.push(`- Snapshot: ${escapeMarkdown(report.coverage.snapshot)}`);
  lines.push(`- Truncated: ${report.coverage.truncated ? "yes" : "no"}`);
  if (report.coverage.failures.length === 0) lines.push("- Failures: none");
  for (const failure of report.coverage.failures) lines.push(`- Failure: ${escapeMarkdown(failure)}`);
  lines.push("- Markdown skipped counts skipped directories and symlink entries. JSONL skipped counts records with no links.");
  lines.push("");
  for (const warning of report.warnings) lines.push(`> ${escapeMarkdown(warning)}`, "");
  for (const finding of report.findings) {
    lines.push(`## ${escapeMarkdown(stripQuery(finding.target))}`, "");
    lines.push(`- Verdict: ${finding.verdict}`);
    lines.push(`- Base: ${finding.base.state} (${escapeMarkdown(finding.base.reason)})`);
    lines.push(`- Head: ${finding.head.state} (${escapeMarkdown(finding.head.reason)})`);
    if (finding.head.hops.length > 1) lines.push(`- Head hops: ${finding.head.hops.map(escapeMarkdown).join(" -> ")}`);
    if (finding.suggestion) lines.push(`- Suggestion: ${escapeMarkdown(finding.suggestion)}`);
    for (const reference of finding.references) {
      lines.push(`- ${escapeMarkdown(reference.file)}:${reference.line}:${reference.column}`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function writeReport(report: Report, outDir: string): { jsonPath: string; markdownPath: string } {
  fs.mkdirSync(outDir, { recursive: true });
  const safe: Report = {
    ...report,
    findings: report.findings.map(publicFinding),
  };
  const jsonPath = path.join(outDir, "report.json");
  const markdownPath = path.join(outDir, "report.md");
  fs.writeFileSync(jsonPath, `${JSON.stringify(safe, null, 2)}\n`);
  fs.writeFileSync(markdownPath, renderMarkdown(safe));
  return { jsonPath, markdownPath };
}

export function renderSummary(report: Report): string {
  const previouslyValid = report.coverage.scope.validToUnknown;
  const ratio = formatUnknownRatio(report.coverage.scope.unknownRatio);
  const scopeLine = `Unknown ${report.summary.unknown} (${previouslyValid} previously valid), ratio ${ratio}. Only provided sources were checked.`;
  if (report.summary.empty) return ["未收录引用", scopeLine].join("\n");
  return [
    `BacklinkGuard: ${report.summary.newFailures} new failures across ${report.summary.newFailureTargets} targets.`,
    `References ${report.summary.references}, unique targets ${report.summary.uniqueTargets}. Configured sources: ${report.coverage.scope.configuredSources}; sources with checked references: ${report.coverage.scope.activeSources}.`,
    scopeLine,
  ].join("\n");
}
