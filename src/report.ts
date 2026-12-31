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

function summaryLines(report: Report): string[] {
  return [
    "# BacklinkGuard report",
    "",
    report.summary.empty ? "未收录引用" : `References: ${report.summary.references}`,
    "",
    `- Unique targets: ${report.summary.uniqueTargets}`,
    `- Sources: ${report.summary.sources}`,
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
  header.push("The full report exceeds the GitHub step summary limit. See `backlink-guard-report/report.md` in the runner workspace.", "");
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
  const lines = [...summaryLines(report), "## Coverage", ""];
  for (const source of report.coverage.sources) {
    lines.push(`- ${escapeMarkdown(source.id)} (${escapeMarkdown(source.type)}): ${source.references} references, ${source.skipped} skipped, ${escapeMarkdown(source.location)}`);
  }
  lines.push(`- Snapshot: ${escapeMarkdown(report.coverage.snapshot)}`);
  lines.push(`- Truncated: ${report.coverage.truncated ? "yes" : "no"}`);
  if (report.coverage.failures.length === 0) lines.push("- Failures: none");
  for (const failure of report.coverage.failures) lines.push(`- Failure: ${escapeMarkdown(failure)}`);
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
  if (report.summary.empty) return "未收录引用";
  return [
    `BacklinkGuard: ${report.summary.newFailures} new failures across ${report.summary.newFailureTargets} targets.`,
    `References ${report.summary.references}, unique targets ${report.summary.uniqueTargets}, sources ${report.summary.sources}.`,
  ].join("\n");
}
