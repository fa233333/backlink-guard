import fs from "node:fs";
import path from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Nodes } from "mdast";
import type { Reference } from "./types.js";
import { GuardError } from "./types.js";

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
    if (node.type === "definition") definitions.set(node.identifier, node.url);
  });
  const refs: Reference[] = [];
  const push = (url: string, line: number, column: number) => {
    refs.push({ ...meta, target: url, line, column });
  };
  const visit = (node: Nodes, insideLink: boolean) => {
    if (node.type === "code" || node.type === "inlineCode" || node.type === "html") return;
    const line = node.position?.start.line ?? 1;
    const column = node.position?.start.column ?? 1;
    if (node.type === "link" && node.url) push(node.url, line, column);
    if (node.type === "linkReference") {
      const url = definitions.get(node.identifier);
      if (url) push(url, line, column);
    }
    if (node.type === "text" && !insideLink) {
      for (const match of node.value.matchAll(BARE_URL)) {
        push(match[0].replace(/[),.;]+$/, ""), line, column);
      }
    }
    if ("children" in node && Array.isArray(node.children)) {
      const nextInside = insideLink || node.type === "link" || node.type === "linkReference";
      for (const child of node.children) visit(child as Nodes, nextInside);
    }
  };
  visit(tree, false);
  return refs;
}

const MARKDOWN_FILE = /\.(md|markdown)$/i;
const SKIP_DIRS = new Set([".git", "node_modules"]);

export function readMarkdownTree(root: string, sourceId: string): { references: Reference[]; skipped: number } {
  if (!fs.existsSync(root)) throw new GuardError(`Markdown source ${sourceId} is missing: ${root}`);
  if (!fs.statSync(root).isDirectory()) throw new GuardError(`Markdown source ${sourceId} must be a directory: ${root}`);
  const references: Reference[] = [];
  let skipped = 0;
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        skipped += 1;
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
    references.push(
      ...extractMarkdown(text, {
        sourceId,
        sourceUrl: relative,
        file: relative,
        kind: "markdown",
      }),
    );
  }
  return { references, skipped };
}
