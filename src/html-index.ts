import fs from "node:fs";
import path from "node:path";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { GuardError } from "./types.js";
import { assertInside } from "./paths.js";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

export interface PageRecord {
  file: string;
  anchors: Set<string>;
  title: string;
  redirectTo: string | null;
}

export interface SiteIndex {
  root: string;
  pages: Map<string, PageRecord[]>;
}

function isElement(node: Node): node is Element {
  return "tagName" in node;
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find((item) => item.name === name)?.value;
}

function refreshTarget(content: string): string | null {
  const match = content.match(/url\s*=\s*([^;]+)/i);
  if (!match?.[1]) return null;
  return match[1].trim().replace(/^['"]|['"]$/g, "");
}

function collect(
  node: Node,
  anchors: Set<string>,
  title: { value: string },
  redirect: { refresh: string | null; canonical: string | null },
): void {
  if (isElement(node)) {
    const id = attr(node, "id");
    if (id) anchors.add(id);
    if (node.tagName === "a") {
      const name = attr(node, "name");
      if (name) anchors.add(name);
    }
    if (node.tagName === "meta" && attr(node, "http-equiv")?.toLowerCase() === "refresh") {
      const content = attr(node, "content");
      if (content) redirect.refresh = refreshTarget(content);
    }
    if (node.tagName === "link" && attr(node, "rel")?.toLowerCase() === "canonical") {
      redirect.canonical = attr(node, "href") ?? null;
    }
    if (node.tagName === "title" && !title.value) {
      title.value = node.childNodes
        .map((child) => ("value" in child ? child.value : ""))
        .join("")
        .trim();
    }
  }
  if ("childNodes" in node) {
    for (const child of node.childNodes) collect(child, anchors, title, redirect);
  }
}

function pageRedirect(title: string, redirect: { refresh: string | null; canonical: string | null }): string | null {
  if (!redirect.refresh) return null;
  const redirectPage = /^redirecting\b/i.test(title);
  const canonicalMatch = redirect.canonical !== null && redirect.canonical === redirect.refresh;
  return redirectPage || canonicalMatch ? redirect.refresh : null;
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
        const document = parse(html);
        const anchors = new Set<string>();
        const title = { value: "" };
        const redirect = { refresh: null as string | null, canonical: null as string | null };
        collect(document, anchors, title, redirect);
        const relative = path.relative(index.root, full).split(path.sep).join("/");
        const record = { file: relative, anchors, title: title.value, redirectTo: pageRedirect(title.value, redirect) };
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
