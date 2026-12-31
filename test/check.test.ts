import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCheck, exitCodeFor } from "../src/check.js";
import { extractMarkdown } from "../src/markdown.js";
import { renderMarkdown } from "../src/report.js";
import { collectGitHub } from "../src/collect.js";
import { loadConfig } from "../src/config.js";

const demo = path.resolve("examples/demo");

function check(head: string) {
  return runCheck({
    configPath: path.join(demo, "config.json"),
    baseDir: path.join(demo, "base"),
    headDir: path.join(demo, head),
    now: "2026-12-26T00:00:00.000Z",
  });
}

describe("demo fixture", () => {
  it("finds the required before-and-after counts", () => {
    const report = check("head");
    expect(report.summary).toMatchObject({
      references: 7,
      uniqueTargets: 6,
      newFailures: 3,
      newFailureTargets: 2,
      historical: 1,
      fixed: 1,
      compatible: 1,
      unknown: 1,
    });
    expect(exitCodeFor(report, true)).toBe(1);
    expect(exitCodeFor(report, false)).toBe(0);
    expect(report).toMatchSnapshot();
  });

  it("clears new failures after compatibility fixes", () => {
    const report = check("head-fixed");
    expect(report.summary.newFailures).toBe(0);
    expect(report.summary.unknown).toBe(1);
  });

  it("ignores links inside code blocks", () => {
    const refs = extractMarkdown("```md\nhttps://docs.example.org/widget/install/\n```\n", {
      sourceId: "x",
      sourceUrl: "x",
      file: "x.md",
      kind: "markdown",
    });
    expect(refs).toEqual([]);
  });

  it("extracts HTML hrefs and still ignores HTML inside code", () => {
    const refs = extractMarkdown('See <a href="https://docs.example.org/widget/install/">install</a>.\n\n```html\n<a href="https://docs.example.org/widget/faq/">faq</a>\n```\n', {
      sourceId: "x",
      sourceUrl: "x",
      file: "x.md",
      kind: "markdown",
    });
    expect(refs.map((ref) => ref.target)).toEqual(["https://docs.example.org/widget/install/"]);
  });
});

describe("boundaries and failures", () => {
  it("does not treat a similar path prefix as the same site", () => {
    const config = loadConfig(path.join(demo, "config.json"));
    const refs = extractMarkdown("[x](https://docs.example.org/widget-other/install/)", {
      sourceId: "x",
      sourceUrl: "x",
      file: "x.md",
      kind: "markdown",
    });
    expect(refs[0]?.target.includes("/widget-other/")).toBe(true);
    expect(config.siteUrl.pathname).toBe("/widget/");
    const report = check("head");
    expect(report.findings.some((finding) => finding.target.includes("widget-other"))).toBe(false);
  });

  it("reports an empty source list as 未收录引用", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-"));
    fs.writeFileSync(path.join(dir, "empty.jsonl"), "");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "jsonl", id: "empty", file: "./empty.jsonl" }],
    }));
    fs.mkdirSync(path.join(dir, "base"));
    fs.mkdirSync(path.join(dir, "head"));
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.message).toBe("未收录引用");
    expect(exitCodeFor(report, true)).toBe(0);
  });

  it("escapes untrusted markdown in the report", () => {
    const report = check("head");
    const markdown = renderMarkdown(report);
    expect(markdown).not.toContain("<script>");
    expect(markdown).toContain("BacklinkGuard report");
    expect(markdown).toContain("## Scope");
    expect(markdown).toContain("## Coverage");
    expect(markdown).toContain("This report only covers the sources provided in the config. It does not measure how many external links exist elsewhere.");
    expect(markdown).toContain("Unverified references are not confirmed to be working.");
  });

  it("keeps absolute source paths and query strings out of the written report", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-secret-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[q](https://docs.example.org/widget/install/?token=SECRET)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(demo, "base"),
      headDir: path.join(demo, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    const json = JSON.stringify(report);
    expect(json).not.toContain("SECRET");
    expect(json).not.toContain(dir);
    expect(report.coverage.sources[0]?.location).toBe("guide");
    expect(report.findings[0]?.target).toBe("https://docs.example.org/widget/install/");
  });

  it("suggests a moved page only after the candidate page exists", () => {
    const report = check("head");
    const install = report.findings.find((finding) => finding.target.endsWith("/install/"));
    expect(install?.verdict).toBe("new-failure");
    expect(install?.suggestion).toContain("https://docs.example.org/widget/start/install/");
    expect(install?.suggestion).toContain("not applied");
  });

  it("keeps a Chinese anchor when the page still has that id", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-zh-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[安装](https://docs.example.org/widget/zh/#安装)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "zh"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "zh", "index.html"), '<h1 id="安装">安装</h1>');
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.compatible).toBe(1);
  });

  it("marks a redirect loop as unknown", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-loop-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[loop](https://docs.example.org/widget/loop/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side));
      fs.writeFileSync(path.join(dir, side, "redirects.json"), JSON.stringify({ "loop/": "loop/" }));
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.unknown).toBe(1);
  });

  it("counts scope by config source and keeps filtered links out of markdown", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-scope-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), [
      "[on](https://docs.example.org/widget/install/?token=SECRET)",
      "[off](https://other.example/widget/install/?token=SECRET)",
      "[rel](/widget/install/)",
      "",
    ].join("\n"));
    fs.writeFileSync(path.join(dir, "threads.jsonl"), [
      '{"id":"a#1","url":"https://github.com/a/a/issues/1","kind":"issue","body":"https://docs.example.org/widget/install/"}',
      '{"id":"a#1","url":"https://github.com/a/a/issues/1","kind":"issue","body":"https://docs.example.org/widget/install/"}',
      '{"id":"a#2","url":"https://github.com/a/a/issues/2","kind":"issue","body":"https://other.example/off/?token=SECRET"}',
    ].join("\n"));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [
        { type: "markdown", id: "guide*[x]", root: "./guide" },
        { type: "jsonl", id: "discussions", file: "./threads.jsonl" },
      ],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1>Install</h1>");
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.coverage.scope.extracted).toBe(report.coverage.scope.checked + report.coverage.scope.outOfScope + report.coverage.scope.duplicates);
    for (const source of report.coverage.sources) {
      expect(source.references).toBe(source.checked + source.outOfScope + source.duplicates);
    }
    expect(report.coverage.sources[0]?.checked).toBe(1);
    expect(report.coverage.sources[0]?.outOfScope).toBe(2);
    expect(report.coverage.sources[1]?.duplicates).toBe(1);
    expect(report.coverage.scope.activeSources).toBe(2);
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("This report only covers the sources provided in the config.");
    expect(markdown).not.toContain("SECRET");
    expect(markdown).not.toContain("token=");
    expect(markdown).toContain("guide\\*\\[x\\]");
  });

  it("counts a JSONL file with many records as one active source", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-jsonl-many-"));
    fs.writeFileSync(path.join(dir, "threads.jsonl"), [
      '{"id":"a#1","url":"https://github.com/a/a/issues/1","kind":"issue","body":"https://docs.example.org/widget/install/"}',
      '{"id":"a#2","url":"https://github.com/a/a/issues/2","kind":"issue","body":"https://docs.example.org/widget/install/"}',
    ].join("\n"));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "jsonl", id: "discussions", file: "./threads.jsonl" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1>Install</h1>");
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.sources).toBe(2);
    expect(report.coverage.scope.configuredSources).toBe(1);
    expect(report.coverage.scope.activeSources).toBe(1);
  });

  it("keeps colliding markdown and JSONL source ids on separate config sources", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-collide-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/install/)\n");
    fs.writeFileSync(path.join(dir, "threads.jsonl"), '{"id":"page","url":"https://github.com/a/a/issues/1","kind":"issue","body":"https://docs.example.org/widget/install/"}\n');
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [
        { type: "markdown", id: "threads:page", root: "./guide" },
        { type: "jsonl", id: "threads", file: "./threads.jsonl" },
      ],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1>Install</h1>");
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.sources).toBe(1);
    expect(report.coverage.scope.configuredSources).toBe(2);
    expect(report.coverage.scope.activeSources).toBe(2);
    expect(report.coverage.sources[0]?.checked).toBe(1);
    expect(report.coverage.sources[1]?.checked).toBe(1);
  });
});

describe("collector", () => {
  it("retries a rate limit and writes JSONL", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-collect-"));
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
      }
      if (calls === 2) {
        return new Response(JSON.stringify([
          { number: 7, html_url: "https://github.com/acme/widget/issues/7", body: "See https://docs.example.org/widget/install/" },
        ]), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify([
        { id: 99, html_url: "https://github.com/acme/widget/issues/7#issuecomment-99", body: "Still broken" },
      ]), { status: 200, headers: { "content-type": "application/json" } });
    };
    const outFile = path.join(dir, "out.jsonl");
    const result = await collectGitHub({
      repo: "acme/widget",
      outFile,
      limit: 10,
      fetchImpl,
      sleep: async () => undefined,
    });
    expect(result.written).toBe(2);
    expect(fs.readFileSync(outFile, "utf8")).toContain("acme/widget#7/comment-99");
  });

  it("stops at the limit and records resume state", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-limit-"));
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify([
      { number: 1, html_url: "https://github.com/acme/widget/issues/1", body: "a" },
      { number: 2, html_url: "https://github.com/acme/widget/issues/2", body: "b" },
    ]), { status: 200, headers: { link: '<https://api.github.com/repos/acme/widget/issues?page=2>; rel="next"' } });
    const stateFile = path.join(dir, "state.json");
    const result = await collectGitHub({
      repo: "acme/widget",
      outFile: path.join(dir, "out.jsonl"),
      limit: 1,
      stateFile,
      fetchImpl,
    });
    expect(result.complete).toBe(false);
    expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).written).toBe(1);
  });

  it("rewrites the output file on a fresh collection", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-rerun-"));
    const outFile = path.join(dir, "out.jsonl");
    fs.writeFileSync(outFile, `${JSON.stringify({ id: "stale", url: "https://example.org", kind: "issue", body: "old" })}\n`);
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes("/comments")) return new Response("[]", { status: 200 });
      return new Response(JSON.stringify([
        { number: 3, html_url: "https://github.com/acme/widget/issues/3", body: "fresh" },
      ]), { status: 200 });
    };
    const result = await collectGitHub({ repo: "acme/widget", outFile, limit: 10, fetchImpl });
    const text = fs.readFileSync(outFile, "utf8");
    expect(result.complete).toBe(true);
    expect(text).toContain("acme/widget#3");
    expect(text).not.toContain("stale");
  });

  it("does not retry a permission error as a rate limit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-403-"));
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response("nope", { status: 403 });
    };
    await expect(collectGitHub({
      repo: "acme/widget",
      outFile: path.join(dir, "out.jsonl"),
      limit: 10,
      fetchImpl,
      sleep: async () => undefined,
    })).rejects.toThrow("GitHub request failed with 403");
    expect(calls).toBe(1);
  });

  it("resumes the unfinished page without duplicating records", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-mid-"));
    const outFile = path.join(dir, "out.jsonl");
    const stateFile = path.join(dir, "state.json");
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes("/comments")) return new Response("[]", { status: 200 });
      return new Response(JSON.stringify([
        { number: 1, html_url: "https://github.com/acme/widget/issues/1", body: "a" },
        { number: 2, html_url: "https://github.com/acme/widget/issues/2", body: "b" },
      ]), { status: 200 });
    };
    const first = await collectGitHub({ repo: "acme/widget", outFile, limit: 1, stateFile, fetchImpl });
    expect(first.complete).toBe(false);
    const second = await collectGitHub({ repo: "acme/widget", outFile, limit: 10, stateFile, fetchImpl });
    const lines = fs.readFileSync(outFile, "utf8").trim().split("\n");
    expect(second.written).toBe(2);
    expect(second.complete).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("acme/widget#1");
    expect(lines[1]).toContain("acme/widget#2");
  });
});
