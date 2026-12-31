import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { runCheck } from "../src/check.js";
import { renderMarkdown, stripQuery, writeReport } from "../src/report.js";

it("keeps fragments when removing queries from relative source URLs", () => {
  expect(stripQuery("//user:pass@example.org/file?q=1#part")).toBe("//example.org/file#part");
  expect(stripQuery("issue?q=1#part?x")).toBe("issue#part?x");
  expect(stripQuery("issue#part?x")).toBe("issue#part?x");
});

it("removes URL credentials and query strings from sources, targets and failed redirects", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-report-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, "config.json");
  const site = "https://docs.example.org/project/";
  fs.writeFileSync(configPath, JSON.stringify({
    site, sources: [{ type: "jsonl", id: "issues", file: "issues.jsonl" }],
  }));
  const rules = {
    "/cross": "//PRIVATE:PRIVATE@other.example.org/docs?key=PRIVATE#part",
    "/outside": "https://docs.example.org/other?key=PRIVATE",
    "/bad": "/bad%ZZ?key=PRIVATE",
    "/unsupported": "data:text/plain,PRIVATE",
  };
  const rows = Object.keys(rules).map((route) => JSON.stringify({
    id: route.slice(1), kind: "issue",
    url: "https://PRIVATE:PRIVATE@example.org/issue?key=PRIVATE#comment",
    body: `[guide](https://PRIVATE:PRIVATE@docs.example.org/project${route}?key=PRIVATE#intro)`,
  }));
  fs.writeFileSync(path.join(dir, "issues.jsonl"), rows.join("\n"));
  fs.writeFileSync(path.join(dir, "redirects.json"), JSON.stringify(rules));
  const report = runCheck({ configPath, baseDir: dir, headDir: dir });
  expect(report.summary.unknown).toBe(4);
  const written = writeReport(report, path.join(dir, "out"));
  for (const text of [JSON.stringify(report), renderMarkdown(report),
    fs.readFileSync(written.jsonPath, "utf8"), fs.readFileSync(written.markdownPath, "utf8")]) {
    expect(text).not.toContain("PRIVATE");
  }
  const cross = report.findings.find((finding) => finding.target === site + "cross#intro");
  expect(cross?.head.finalUrl).toBe("https://other.example.org/docs#part");
  expect(cross?.references[0]?.sourceUrl).toBe("https://example.org/issue#comment");
});
