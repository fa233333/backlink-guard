import path from "node:path";
import { loadConfig } from "./config.js";
import { readMarkdownTree } from "./markdown.js";
import { readJsonl } from "./jsonl.js";
import { buildIndex, lookupPage } from "./html-index.js";
import { loadRedirects, resolveReference } from "./resolve.js";
import { isInsideSite } from "./paths.js";
import { stripQuery } from "./report.js";
import type { Finding, Reference, Report, Resolution, Verdict } from "./types.js";
import { GuardError } from "./types.js";

function verdictFor(base: Resolution, head: Resolution): Verdict {
  if (base.state === "unknown" || head.state === "unknown") return "unknown";
  const baseOk = base.state === "valid";
  const headOk = head.state === "valid";
  if (baseOk && !headOk) return "new-failure";
  if (!baseOk && !headOk) return "historical";
  if (!baseOk && headOk) return "fixed";
  return "compatible";
}

function coverageLocation(configDir: string, absolute: string): string {
  const relative = path.relative(configDir, absolute);
  if (!relative) return ".";
  if (path.isAbsolute(relative)) return path.basename(absolute);
  return relative.split(path.sep).join("/");
}

function lastSegment(route: string): string {
  const clean = route.replace(/\/+$/, "");
  const leaf = clean.split("/").filter(Boolean).at(-1) ?? "";
  return leaf.endsWith(".html") ? leaf.slice(0, -".html".length) : leaf;
}

function preferredRoute(routes: string[]): string | null {
  const ranked = [...routes].sort((a, b) => {
    const score = (route: string) => {
      if (route.endsWith(".html")) return 2;
      if (route.endsWith("/")) return 0;
      return 1;
    };
    return score(a) - score(b) || a.length - b.length || a.localeCompare(b);
  });
  return ranked[0] ?? null;
}

function suggestedUrl(route: string, site: URL, fragment: string): string {
  const base = route === "/" ? site.toString() : new URL(route.replace(/^\//, ""), site).toString();
  if (!fragment) return base;
  const url = new URL(base);
  url.hash = fragment;
  return url.toString();
}

function suggestionFor(target: string, headIndex: ReturnType<typeof buildIndex>, site: URL): string | null {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  const leaf = lastSegment(url.pathname);
  if (!leaf) return null;
  let fragment = "";
  try {
    fragment = url.hash ? decodeURIComponent(url.hash.slice(1)) : "";
  } catch {
    return null;
  }

  const pages = new Map<string, { anchors: Set<string>; title: string; routes: string[] }>();
  for (const [route, records] of headIndex.pages) {
    if (records.length !== 1) continue;
    const page = records[0];
    if (!page) continue;
    const entry = pages.get(page.file) ?? { anchors: page.anchors, title: page.title, routes: [] };
    entry.routes.push(route);
    pages.set(page.file, entry);
  }

  const matchesLeaf = (page: { title: string; routes: string[] }) =>
    page.routes.some((route) => lastSegment(route) === leaf)
    || (page.title !== "" && page.title.toLowerCase() === leaf.toLowerCase());

  let candidates = [...pages.values()].filter((page) => matchesLeaf(page) && (!fragment || page.anchors.has(fragment)));
  if (candidates.length === 0 && fragment) {
    candidates = [...pages.values()].filter((page) => page.anchors.has(fragment));
  }
  if (candidates.length !== 1) return null;
  const candidate = candidates[0];
  if (!candidate) return null;
  const route = preferredRoute(candidate.routes);
  if (!route) return null;
  const found = lookupPage(headIndex, route);
  if (!found.page) return null;
  if (fragment && !found.page.anchors.has(fragment)) return null;
  return `Possible replacement ${suggestedUrl(route, site, fragment)}, based on path or title similarity. This guess was not applied.`;
}

export function runCheck(options: {
  configPath: string;
  baseDir: string;
  headDir: string;
  now?: string;
}): Report {
  const config = loadConfig(options.configPath);
  const collected: Reference[] = [];
  const coverageSources: Report["coverage"]["sources"] = [];
  for (const source of config.sources) {
    const loaded = source.type === "markdown" ? readMarkdownTree(source.root, source.id) : readJsonl(source.file, source.id);
    collected.push(...loaded.references);
    coverageSources.push({
      id: source.id,
      type: source.type,
      location: coverageLocation(config.configDir, source.type === "markdown" ? source.root : source.file),
      references: loaded.references.length,
      skipped: loaded.skipped,
    });
  }

  const onSite = collected.filter((reference) => {
    try {
      const url = new URL(reference.target);
      if (url.origin !== config.siteUrl.origin) return false;
      try {
        return isInsideSite(config.siteUrl, url);
      } catch {
        return url.pathname.includes(config.siteUrl.pathname.replace(/\/$/, ""));
      }
    } catch {
      return false;
    }
  });

  const deduped = new Map<string, Reference>();
  for (const reference of onSite) {
    const key = `${reference.sourceId}|${reference.file}|${reference.line}|${reference.column}|${reference.target}`;
    if (!deduped.has(key)) deduped.set(key, reference);
  }
  const references = [...deduped.values()];

  const baseIndex = buildIndex(options.baseDir);
  const headIndex = buildIndex(options.headDir);
  const baseRedirects = loadRedirects(options.baseDir, config.redirects);
  const headRedirects = loadRedirects(options.headDir, config.redirects);

  const grouped = new Map<string, Reference[]>();
  for (const reference of references) {
    const key = stripQuery(reference.target);
    const list = grouped.get(key) ?? [];
    list.push(reference);
    grouped.set(key, list);
  }

  const findings: Finding[] = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([target, refs]) => {
      const base = resolveReference(target, config.siteUrl, baseIndex, baseRedirects);
      const head = resolveReference(target, config.siteUrl, headIndex, headRedirects);
      const verdict = verdictFor(base, head);
      const suggestion = verdict === "new-failure" ? suggestionFor(target, headIndex, config.siteUrl) : null;
      return {
        target: stripQuery(target),
        verdict,
        base,
        head,
        suggestion,
        references: refs
          .map((reference) => ({
            sourceId: reference.sourceId,
            sourceUrl: reference.kind === "markdown" ? reference.sourceUrl : stripQuery(reference.sourceUrl),
            file: reference.file,
            line: reference.line,
            column: reference.column,
          }))
          .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column),
      };
    });

  const count = (verdict: Verdict) => findings.filter((finding) => finding.verdict === verdict).reduce((sum, finding) => sum + finding.references.length, 0);
  const newFailureTargets = findings.filter((finding) => finding.verdict === "new-failure").length;
  const sources = new Set(references.map((reference) => reference.sourceId));
  const warnings: string[] = [];
  if (baseRedirects.file || headRedirects.file) {
    warnings.push("Redirect rules were read from the build output and have not been verified on the live site.");
  }

  return {
    schemaVersion: 1,
    generatedAt: options.now ?? new Date().toISOString(),
    coverage: {
      sources: coverageSources,
      snapshot: "local",
      truncated: false,
      failures: [],
    },
    summary: {
      references: references.length,
      uniqueTargets: findings.length,
      sources: sources.size,
      newFailures: count("new-failure"),
      newFailureTargets,
      historical: count("historical"),
      fixed: count("fixed"),
      compatible: count("compatible"),
      unknown: count("unknown"),
      empty: references.length === 0,
      message: references.length === 0 ? "未收录引用" : null,
    },
    findings,
    warnings,
  };
}

export function exitCodeFor(report: Report, failOnNew: boolean): number {
  if (failOnNew && report.summary.newFailures > 0) return 1;
  return 0;
}

export function parseFailOn(value: string | undefined): boolean {
  if (value === undefined || value === "") return false;
  if (value === "new") return true;
  throw new GuardError('fail-on must be "new" or empty');
}

export function assertBuildDirs(baseDir: string, headDir: string): void {
  if (!baseDir || !headDir) throw new GuardError("Both --base and --head are required");
}
