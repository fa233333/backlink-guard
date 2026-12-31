import fs from "node:fs";
import path from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import type { Nodes } from "mdast";
import type { Reference } from "./types.js";
import { GuardError } from "./types.js";

type HtmlNode = DefaultTreeAdapterMap["node"];
type HtmlElement = DefaultTreeAdapterMap["element"];

function isHtmlElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node;
}

function extractHtmlHrefs(html: string) {
  const hrefs: Array<{ href: string; line: number; column: number }> = [];
  const visit = (node: HtmlNode) => {
    if (isHtmlElement(node)) {
      if (node.tagName === "pre" || node.tagName === "code") return;
      if (node.tagName === "a" || node.tagName === "area") {
        const href = node.attrs.find((item) => item.name === "href")?.value;
        const location = node.sourceCodeLocation;
        if (href && location) hrefs.push({ href, line: location.startLine, column: location.startCol });
      }
    }
    if ("childNodes" in node) {
      for (const child of node.childNodes) visit(child);
    }
  };
  visit(parseFragment(html, { sourceCodeLocationInfo: true }));
  return hrefs;
}

// Inline HTML tags and their Markdown contents are separate sibling nodes.
// Only skip matched pairs, so a stray opening tag cannot hide later links.
function inlineHtmlPairs(children: readonly Nodes[]) {
  const pairs = new Map<number, number>();
  const open: Array<{ tag: string; index: number }> = [];
  for (const [index, child] of children.entries()) {
    if (child.type !== "html") continue;
    const end = /^<\/(a|code|pre)\s*>$/i.exec(child.value)?.[1];
    const start = open.at(-1);
    if (end && start?.tag === end.toLowerCase()) {
      pairs.set(start.index, index);
      open.pop();
      continue;
    }
    const tag = /^<(a|code|pre)(?=[\s>])/i.exec(child.value)?.[1];
    if (tag && !child.value.endsWith("/>")) open.push({ tag: tag.toLowerCase(), index });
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

export function readMarkdownTree(root: string, sourceId: string): { references: Reference[]; skipped: number } {
  if (!fs.existsSync(root)) throw new GuardError(`Markdown source ${sourceId} is missing: ${root}`);
  if (!fs.statSync(root).isDirectory()) throw new GuardError(`Markdown source ${sourceId} is not a directory: ${root}`);
  const references: Reference[] = [];
  let skipped = 0;
  const files: string[] = [];
  const rootReal = fs.realpathSync(root);
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const real = fs.realpathSync(full);
          if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
            skipped += 1;
            continue;
          }
          const stats = fs.statSync(real);
          if (stats.isFile() && MARKDOWN_FILE.test(entry.name)) files.push(full);
          else skipped += 1;
        } catch {
          skipped += 1;
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          skipped += 1;
          continue;
        }
        visit(full);
      } else if (entry.isFile() && MARKDOWN_FILE.test(entry.name)) files.push(full);
    }
  };
  visit(root);
  files.sort();
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const relative = path.relative(root, file).split(path.sep).join("/");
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
