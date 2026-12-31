import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { runCheck } from "../src/check.js";

function suggestion(target: string, pages: Record<string, string>, redirects = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-suggest-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const site = "https://docs.example.org/widget";
  const configPath = path.join(dir, "config.json");
  const baseDir = path.join(dir, "base");
  const headDir = path.join(dir, "head");
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write(configPath, JSON.stringify({ site, sources: [{ id: "guide", type: "markdown", root: "guide" }] }));
  write(path.join(dir, "guide", "a.md"), `[read](${site}/${target})`);
  const [leaf = ""] = target.split("#");
  write(path.join(baseDir, decodeURIComponent(leaf), "index.html"), '<h1 id="50%">Guide</h1>');
  for (const [route, content] of Object.entries(pages)) {
    write(path.join(headDir, route, "index.html"), content);
  }
  write(path.join(headDir, "redirects.json"), JSON.stringify(redirects));
  const report = runCheck({ configPath, baseDir, headDir });
  expect(report.summary.newFailures).toBe(1);
  return report.findings[0]?.suggestion;
}

describe("replacement suggestions", () => {
  it("retains the site prefix and encodes path segments and anchors exactly once", () => {
    const result = suggestion("start#50%25", { "C#/start": '<h1 id="50%">Guide</h1>' });
    expect(result).toContain("https://docs.example.org/widget/C%23/start/#50%25");
  });

  it("compares decoded non-ASCII file names", () => {
    expect(suggestion("%E5%AE%89%E8%A3%85", { "guide/安装": "" }))
      .toContain("https://docs.example.org/widget/guide/%E5%AE%89%E8%A3%85/");
  });

  it("does not suggest a page that redirects to a missing destination", () => {
    expect(suggestion("old", { "new/old": "" }, { "/new/old/": "/missing" })).toBeNull();
  });

  it("counts a matching title and route on one page only once", () => {
    expect(suggestion("start", { "guide/start": "<title>Start</title>" })).toContain("/guide/start/");
  });

  it("suppresses guesses when two different pages match", () => {
    expect(suggestion("old", { "new/old": "", "other": "<title>Old</title>" })).toBeNull();
  });

  it("requires a unique page for an anchor-only match", () => {
    const page = '<h1 id="50%">Guide</h1>';
    expect(suggestion("old#50%25", { different: page })).toContain("/different/#50%25, based on a unique matching anchor");
    expect(suggestion("old#50%25", { different: page, other: page })).toBeNull();
  });
});
