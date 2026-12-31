import { describe, expect, it } from "vitest";
import { extractMarkdown } from "../src/markdown.js";

function links(text: string) {
  return extractMarkdown(text, { sourceId: "guide", sourceUrl: "a.md", file: "a.md", kind: "markdown" })
    .map(({ target, line, column }) => ({ target, line, column }));
}

const url = "https://docs.example.org/intro";

describe("Markdown source references", () => {
  it("uses the first definition for duplicate reference labels", () => {
    const text = `[read][Guide]\n\n[guide]: ${url}\n[GUIDE]: https://other.example.org/\n`;
    expect(links(text)).toEqual([{ target: url, line: 1, column: 1 }]);
  });

  it("keeps distinct positions for repeated links in an HTML block", () => {
    const tag = `<a href="${url}">read</a>`;
    const text = ["<div>", "  " + tag, "  " + tag + tag, "</div>"].join("\r\n");
    expect(links(text)).toEqual([
      { target: url, line: 2, column: 3 },
      { target: url, line: 3, column: 3 },
      { target: url, line: 3, column: 3 + tag.length },
    ]);
  });

  it("accounts for Markdown containers and preceding inline text", () => {
    expect(links(`> <div>\n>   <a href="${url}">read</a>\n> </div>\n\nSee <a href="${url}">read</a>`)).toEqual([
      { target: url, line: 2, column: 5 },
      { target: url, line: 5, column: 5 },
    ]);
  });

  it("counts an inline HTML link once when its label is a URL", () => {
    const tag = `<a href="${url}">${url}</a>`;
    expect(links(tag + " " + url)).toEqual([
      { target: url, line: 1, column: 1 },
      { target: url, line: 1, column: tag.length + 2 },
    ]);
  });

  it("skips inline HTML code and preformatted link examples without hiding the next link", () => {
    const tag = `<a href="${url}">read</a>`;
    const text = `Text <CODE class="ex">${url} ${tag}</CODE>\n\n<pre>\n${tag}\n</pre>\n\n${tag}`;
    expect(links(text)).toEqual([{ target: url, line: 7, column: 1 }]);
  });

  it.each(["script", "STYLE", "textarea", "title"])(
    "ignores URL text and literal link tags inside an inline %s element",
    (tag) => {
      const prefix = `Example <${tag}>${url} <a href="${url}"></${tag}> See `;
      expect(links(prefix + url)).toEqual([{ target: url, line: 1, column: prefix.length + 1 }]);
    },
  );

  it("keeps code pairs intact around an unmatched script tag", () => {
    const prefix = `Example <code><script>${url}</code> See `;
    expect(links(prefix + url)).toEqual([{ target: url, line: 1, column: prefix.length + 1 }]);
  });

  it("locates repeated bare URLs found in a single text node", () => {
    expect(links(`x${url} y${url}\nz${url}`)).toEqual([
      { target: url, line: 1, column: 2 },
      { target: url, line: 1, column: url.length + 4 },
      { target: url, line: 2, column: 2 },
    ]);
  });

  it.each(['<a id="title" />', '<a id="title">Title</a >', '<a id="title">'])(
    "does not lose later links after %s",
    (tag) => {
      expect(links(`Title ${tag} ${url}`).map((link) => link.target)).toEqual([url]);
    },
  );

  it("handles nested inline code tags and image map links in a block", () => {
    const text = `See <code>x <code>y</code> ${url}</code>\n\n<div>\n<area href="${url}">\n</div>`;
    expect(links(text)).toEqual([{ target: url, line: 4, column: 1 }]);
  });
});

it("reads a deeply nested link without overflowing the call stack", () => {
  const html = "<div>".repeat(7000) + `<a href="${url}">read</a>` + "</div>".repeat(7000);
  expect(links(html)).toEqual([{ target: url, line: 1, column: 35001 }]);
}, 15000);
