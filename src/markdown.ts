import fs from "node:fs";
import path from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { parseFragment } from "parse5";
import type { Nodes } from "mdast";
import type { Reference } from "./types.js";
import { htmlElements } from "./html-walk.js";
import { isMarkdownReport } from "./report-files.js";
import { GuardError } from "./types.js";

const CODE_TAGS = new Set(["pre", "code"]);
const TEXT_ONLY_TAGS = new Set(["script", "style", "textarea", "title"]);

function extractHtmlHrefs(html: string) {
  const hrefs: Array<{ href: string; line: number; column: number }> = [];
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  for (const node of htmlElements(fragment, CODE_TAGS)) {
    if (node.tagName !== "a" && node.tagName !== "area") continue;
    const href = node.attrs.find((item) => item.name === "href")?.value;
    const location = node.sourceCodeLocation;
    if (href && location) hrefs.push({ href, line: location.startLine, column: location.startCol });
  }
  return hrefs;
}

function closingTag(html: string) {
  return /^<\/([a-z]+)\s*>$/i.exec(html)?.[1]?.toLowerCase();
}

// Inline HTML tags and their Markdown contents are separate sibling nodes.
// Only skip matched pairs, so a stray opening tag cannot hide later links.
function inlineHtmlPairs(children: readonly Nodes[]) {
  const pairs = new Map<number, number>();
  // Ignore unclosed text-only tags so later code and link pairs still work.
  const lastClose = new Map<string, number>();
  for (const [index, child] of children.entries()) {
    if (child.type !== "html") continue;
    const end = closingTag(child.value);
    if (end && TEXT_ONLY_TAGS.has(end)) lastClose.set(end, index);
  }
  const open: Array<{ tag: string; index: number }> = [];
  for (const [index, child] of children.entries()) {
    if (child.type !== "html") continue;
    const end = closingTag(child.value);
    const start = open.at(-1);
    if (start && start.tag === end) {
      pairs.set(start.index, index);
      open.pop();
      continue;
    }
    // A literal "<a>" in a script or text area cannot start a nested link.
    if (start && TEXT_ONLY_TAGS.has(start.tag)) continue;
    const tag = /^<([a-z]+)(?=[\s>])/i.exec(child.value)?.[1]?.toLowerCase();
    if (!tag || child.value.endsWith("/>")) continue;
    if (tag === "a" || CODE_TAGS.has(tag) || (lastClose.get(tag) ?? -1) > index) open.push({ tag, index });
  }
  return pairs;
}

const BARE_URL = /https?:\/\/[^\s<>"'`]+/g;

function walk(node: Nodes, visit: (node: Nodes) => void): void {
  visit(node);
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) walk(child as Nodes, visit);
  }
}

export function extractMarkdown(text: string, meta: Omit<Reference, "line" | "column" | "target">): Reference[] {
  const tree = fromMarkdown(text, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const definitions = new Map<string, string>();
  walk(tree, (node) => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
  });
  const refs: Reference[] = [];
  let sourceLines: string[] | undefined;
  // Markdown removes container prefixes (e.g. "> ") from continuation lines.
  const lineOffset = (line: number, content: string) => {
    sourceLines ??= text.split(/\r\n?|\n/);
    return Math.max(0, sourceLines[line - 1]?.indexOf(content) ?? 0);
  };
  const push = (url: string, line: number, column: number) => {
    refs.push({ ...meta, target: url, line, column });
  };
  const visit = (node: Nodes, insideLink: boolean) => {
    if (node.type === "code" || node.type === "inlineCode") return;
    const line = node.position?.start.line ?? 1;
    const column = node.position?.start.column ?? 1;
    if (node.type === "html") {
      const lines = node.value.split(/\r\n?|\n/);
      for (const link of extractHtmlHrefs(node.value)) {
        const linkLine = line + link.line - 1;
        const offset = link.line === 1 ? column - 1 : lineOffset(linkLine, lines[link.line - 1] ?? "");
        push(link.href, linkLine, offset + link.column);
      }
      return;
    }
    if (node.type === "link" && node.url) push(node.url, line, column);
    if (node.type === "linkReference") {
      const url = definitions.get(node.identifier);
      if (url) push(url, line, column);
    }
    if (node.type === "text" && !insideLink && node.value.includes("http")) {
      node.value.split(/\r\n?|\n/).forEach((content, i) => {
        for (const match of content.matchAll(BARE_URL)) {
          const offset = i === 0 ? column - 1 : lineOffset(line + i, content);
          push(match[0].replace(/[),.;]+$/, ""), line + i, offset + match.index + 1);
        }
      });
    }
    if ("children" in node && Array.isArray(node.children)) {
      const nextInside = insideLink || node.type === "link" || node.type === "linkReference";
      const inline = node.type !== "root" && node.type !== "blockquote" && node.type !== "listItem"
        && node.type !== "footnoteDefinition";
      let pairs: Map<number, number> | undefined;
      let skipThrough = -1;
      for (const [index, child] of node.children.entries()) {
        if (index <= skipThrough) continue;
        visit(child as Nodes, nextInside);
        if (inline && child.type === "html") {
          pairs ??= inlineHtmlPairs(node.children);
          skipThrough = pairs.get(index) ?? index;
        }
      }
    }
  };
  visit(tree, false);
  return refs;
}

const MARKDOWN_FILE = /\.(md|markdown)$/i;
const SKIP_DIRS = new Set([".git", "node_modules"]);

export function readMarkdownTree(
  root: string,
  sourceId: string,
  reports?: ReadonlySet<string>,
): { references: Reference[]; skipped: number } {
  if (!fs.existsSync(root)) throw new GuardError(`Markdown source ${sourceId} is missing: ${root}`);
  if (!fs.statSync(root).isDirectory()) throw new GuardError(`Markdown source ${sourceId} is not a directory: ${root}`);
  const references: Reference[] = [];
  let skipped = 0;
  const files: string[] = [];
  const rootReal = fs.realpathSync(root);
  const include = (file: string, real: string) => {
    if (!reports?.has(real)) {
      files.push(file);
      return;
    }
    // Only a previous report at this exact destination is generated input.
    if (!isMarkdownReport(real)) {
      throw new GuardError(`Cannot write ${real}: it is also a Markdown source`);
    }
  };
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        let real: string;
        try {
          real = fs.realpathSync(full);
          if (!real.startsWith(rootReal + path.sep) || !MARKDOWN_FILE.test(entry.name) || !fs.statSync(real).isFile()) {
            skipped += 1;
            continue;
          }
        } catch {
          skipped += 1;
          continue;
        }
        include(full, real);
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          skipped += 1;
          continue;
        }
        visit(full);
      } else if (entry.isFile() && MARKDOWN_FILE.test(entry.name)) include(full, full);
    }
  };
  visit(rootReal);
  files.sort();
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const relative = path.relative(rootReal, file).split(path.sep).join("/");
    const extracted = extractMarkdown(text, {
      sourceId,
      sourceUrl: relative,
      file: relative,
      kind: "markdown",
    });
    for (const reference of extracted) references.push(reference);
  }
  return { references, skipped };
}
