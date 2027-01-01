import fs from "node:fs";
import path from "node:path";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { GuardError } from "./types.js";
import { htmlElements } from "./html-walk.js";
import { assertInside } from "./paths.js";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

export interface PageRecord {
  file: string;
  anchors: Set<string>;
  title: string;
  redirectTo: string | null;
  baseHref?: string;
}

export interface SiteIndex {
  root: string;
  pages: Map<string, PageRecord[]>;
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find((item) => item.name === name)?.value;
}

function refreshTarget(content: string): string | null {
  // Only the separator after the delay is structural. Later semicolons and
  // "url=" in a query string belong to the destination.
  const delay = /^\s*\d+(?:\.\d*)?\s*[;,]\s*/.exec(content);
  if (!delay && !/^\s*url\s*=/i.test(content)) return null;
  let target = content.slice(delay?.[0].length ?? 0).trimStart().replace(/^url\s*=\s*/i, "").trim();
  const quote = target[0];
  if (quote === "'" || quote === '"') {
    const end = target.indexOf(quote, 1);
    target = target.slice(1, end === -1 ? undefined : end).trim();
  }
  return target || null;
}

function collect(node: Node, file: string): PageRecord {
  const anchors = new Set<string>();
  let title = "";
  let refresh: string | null = null;
  let canonical: string | undefined;
  let baseHref: string | undefined;
  for (const element of htmlElements(node)) {
    const id = attr(element, "id");
    if (id) anchors.add(id);
    if (element.tagName === "a") {
      const name = attr(element, "name");
      if (name) anchors.add(name);
    }
    if (element.tagName === "base") baseHref ??= attr(element, "href");
    if (element.tagName === "meta" && attr(element, "http-equiv")?.toLowerCase() === "refresh") {
      const content = attr(element, "content");
      if (content) refresh ??= refreshTarget(content);
    }
    if (element.tagName === "link" && attr(element, "rel")?.toLowerCase() === "canonical") {
      canonical ??= attr(element, "href");
    }
    if (element.tagName === "title" && !title) {
      title = element.childNodes
        .map((child) => ("value" in child ? child.value : ""))
        .join("")
        .trim();
    }
  }
  const redirectTo = /^redirecting\b/i.test(title) || canonical === refresh ? refresh : null;
  return { file, anchors, title, redirectTo, ...(baseHref !== undefined ? { baseHref } : {}) };
}

function addPage(index: SiteIndex, route: string, record: PageRecord): void {
  const list = index.pages.get(route) ?? [];
  list.push(record);
  index.pages.set(route, list);
}

export function buildIndex(root: string): SiteIndex {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new GuardError(`Build directory is missing: ${root}`);
  }
  const index: SiteIndex = { root: fs.realpathSync(root), pages: new Map() };
  // Real paths currently on the walk. This stops symlink cycles without dropping
  // a second in-tree path that points at a directory already indexed.
  const visiting = new Set<string>();
  const visit = (dir: string) => {
    let realDir: string;
    try {
      realDir = fs.realpathSync(dir);
    } catch {
      return;
    }
    if (visiting.has(realDir)) return;
    visiting.add(realDir);
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        let real = full;
        if (entry.isSymbolicLink()) {
          real = assertInside(index.root, full, "Build file");
          let stats: fs.Stats;
          try {
            stats = fs.statSync(real);
          } catch {
            continue;
          }
          isDir = stats.isDirectory();
          isFile = stats.isFile();
        }
        if (isDir) {
          visit(full);
          continue;
        }
        if (!isFile || !entry.name.toLowerCase().endsWith(".html")) continue;
        const htmlPath = entry.isSymbolicLink() ? real : assertInside(index.root, full, "Build file");
        const html = fs.readFileSync(htmlPath, "utf8");
        const relative = path.relative(index.root, full).split(path.sep).join("/");
        const record = collect(parse(html), relative);
        const lower = relative.toLowerCase();
        if (lower === "index.html") addPage(index, "/", record);
        if (lower.endsWith("/index.html")) {
          addPage(index, `/${relative.slice(0, -"index.html".length)}`, record);
        }
        addPage(index, `/${relative}`, record);
        if (lower.endsWith(".html") && lower !== "index.html") {
          addPage(index, `/${relative.slice(0, -".html".length)}`, record);
        }
      }
    } finally {
      visiting.delete(realDir);
    }
  };
  visit(index.root);
  return index;
}

export function lookupPage(index: SiteIndex, sitePath: string): { page: PageRecord | null; conflict: boolean } {
  const candidates = new Set<string>();
  const clean = sitePath === "" ? "/" : sitePath;
  candidates.add(clean);
  if (!clean.endsWith("/")) candidates.add(`${clean}/`);
  if (clean.endsWith("/") && clean !== "/") candidates.add(clean.slice(0, -1));
  const matches: PageRecord[] = [];
  for (const route of candidates) {
    for (const page of index.pages.get(route) ?? []) {
      if (!matches.includes(page)) matches.push(page);
    }
  }
  if (matches.length > 1) return { page: null, conflict: true };
  return { page: matches[0] ?? null, conflict: false };
}
