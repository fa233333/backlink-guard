import path from "node:path";
import { loadConfig } from "./config.js";
import { readMarkdownTree } from "./markdown.js";
import { readJsonl } from "./jsonl.js";
import { buildIndex, type PageRecord, type SiteIndex } from "./html-index.js";
import { loadRedirects, resolveReference, type RedirectMap } from "./resolve.js";
import { isInsideSite, pageUrl } from "./paths.js";
import { assertSeparateInput, existingReports } from "./report-files.js";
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

function indexSuggestions(index: SiteIndex) {
  const routes = new Map<PageRecord, string[]>();
  const byLeaf = new Map<string, Set<PageRecord>>();
  const byTitle = new Map<string, Set<PageRecord>>();
  const add = (map: Map<string, Set<PageRecord>>, key: string, page: PageRecord) => {
    const matches = map.get(key) ?? new Set<PageRecord>();
    matches.add(page);
    map.set(key, matches);
  };

  for (const [route, records] of index.pages) {
    const [page] = records;
    if (!page || records.length !== 1) continue;
    let aliases = routes.get(page);
    if (!aliases) {
      aliases = [];
      routes.set(page, aliases);
      if (page.title) add(byTitle, page.title.toLowerCase(), page);
    }
    aliases.push(route);
    add(byLeaf, lastSegment(route), page);
  }
  return { routes, byLeaf, byTitle };
}

function indexUniqueAnchors(pages: Iterable<PageRecord>) {
  const byAnchor = new Map<string, PageRecord | null>();
  for (const page of pages) {
    for (const anchor of page.anchors) {
      byAnchor.set(anchor, byAnchor.has(anchor) ? null : page);
    }
  }
  return byAnchor;
}

function createSuggestionFinder(index: SiteIndex, site: URL, redirects: RedirectMap) {
  let candidates: ReturnType<typeof indexSuggestions> | undefined;
  let uniqueAnchors: ReturnType<typeof indexUniqueAnchors> | undefined;
  return (target: string): string | null => {
    // Only new failures reach this point, so the baseline has already decoded the URL.
    const url = new URL(target);
    const leaf = lastSegment(decodeURIComponent(url.pathname));
    if (!leaf) return null;
    const fragment = decodeURIComponent(url.hash.slice(1));
    candidates ??= indexSuggestions(index);
    const matches = new Set(candidates.byLeaf.get(leaf));
    for (const page of candidates.byTitle.get(leaf.toLowerCase()) ?? []) matches.add(page);
    if (fragment) {
      for (const page of matches) {
        if (!page.anchors.has(fragment)) matches.delete(page);
      }
    }
    if (matches.size > 1) return null;
    let [candidate] = matches;
    let reason = "path or title similarity";
    if (!candidate && fragment) {
      uniqueAnchors ??= indexUniqueAnchors(candidates.routes.keys());
      candidate = uniqueAnchors.get(fragment) ?? undefined;
      reason = "a unique matching anchor";
    }
    if (!candidate) return null;
    const route = preferredRoute(candidates.routes.get(candidate) ?? []);
    if (!route) return null;
    const replacement = pageUrl(site, route);
    replacement.hash = url.hash;
    if (resolveReference(replacement.href, site, index, redirects).state !== "valid") return null;
    return `Possible replacement ${replacement.href}, based on ${reason}. This guess was not applied.`;
  };
}

export function runCheck(options: {
  configPath: string;
  baseDir: string;
  headDir: string;
  outDir?: string;
  now?: string;
}): Report {
  const reports = existingReports(options.outDir);
  assertSeparateInput(reports, options.configPath);
  const config = loadConfig(options.configPath);
  const collected: Reference[] = [];
  const coverageSources: Report["coverage"]["sources"] = [];
  for (const source of config.sources) {
    if (source.type === "jsonl") assertSeparateInput(reports, source.file);
    const loaded = source.type === "markdown"
      ? readMarkdownTree(source.root, source.id, reports)
      : readJsonl(source.file, source.id);
    for (const reference of loaded.references) collected.push(reference);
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
      return isInsideSite(config.siteUrl, new URL(reference.target));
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
  assertSeparateInput(reports, baseRedirects.file);
  assertSeparateInput(reports, headRedirects.file);

  const grouped = new Map<string, Reference[]>();
  for (const reference of references) {
    const key = stripQuery(reference.target);
    const list = grouped.get(key) ?? [];
    list.push(reference);
    grouped.set(key, list);
  }

  const suggestionFor = createSuggestionFinder(headIndex, config.siteUrl, headRedirects);
  const findings: Finding[] = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([target, refs]) => {
      const base = resolveReference(target, config.siteUrl, baseIndex, baseRedirects);
      const head = resolveReference(target, config.siteUrl, headIndex, headRedirects);
      const verdict = verdictFor(base, head);
      const suggestion = verdict === "new-failure" ? suggestionFor(target) : null;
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
