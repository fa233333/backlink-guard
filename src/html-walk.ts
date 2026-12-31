import type { DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];

// Keep document order without using the call stack for deeply nested markup.
export function* htmlElements(root: Node, skip?: ReadonlySet<string>): Generator<DefaultTreeAdapterMap["element"]> {
  const pending: Node[] = [root];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    if ("tagName" in node) {
      if (skip?.has(node.tagName)) continue;
      yield node;
    }
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i];
        if (child) pending.push(child);
      }
    }
  }
}
