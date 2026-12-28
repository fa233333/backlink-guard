import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCheck } from "../src/check.js";
import { collectGitHub } from "../src/collect.js";

describe("required edge cases", () => {
  it("counts a duplicated collection record once", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-dup-"));
    fs.writeFileSync(path.join(dir, "threads.jsonl"), [
      '{"id":"a#1","url":"https://github.com/a/a/issues/1","kind":"issue","body":"https://docs.example.org/widget/install/"}',
      '{"id":"a#1","url":"https://github.com/a/a/issues/1","kind":"issue","body":"https://docs.example.org/widget/install/"}',
    ].join("\n"));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "jsonl", id: "discussions", file: "./threads.jsonl" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1 id='install'>Install</h1>");
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.references).toBe(1);
  });

  it("rejects an illegal encoded path as unknown", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-bad-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[bad](https://docs.example.org/widget/%E0%A4%A/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    fs.mkdirSync(path.join(dir, "base"));
    fs.mkdirSync(path.join(dir, "head"));
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.unknown).toBe(1);
  });

  it("resumes collection from the saved page", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-resume-"));
    const stateFile = path.join(dir, "state.json");
    fs.writeFileSync(stateFile, JSON.stringify({ page: 2, written: 1 }));
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      seen.push(String(input));
      if (String(input).includes("/comments")) {
        return new Response("[]", { status: 200 });
      }
      return new Response(JSON.stringify([
        { number: 2, html_url: "https://github.com/acme/widget/issues/2", body: "second" },
      ]), { status: 200 });
    };
    const outFile = path.join(dir, "out.jsonl");
    fs.writeFileSync(outFile, `${JSON.stringify({
      id: "acme/widget#1",
      url: "https://github.com/acme/widget/issues/1",
      kind: "issue",
      body: "first",
    })}\n`);
    const result = await collectGitHub({
      repo: "acme/widget",
      outFile,
      limit: 10,
      stateFile,
      fetchImpl,
    });
    expect(seen[0]).toContain("page=2");
    expect(result.written).toBe(2);
    expect(result.complete).toBe(true);
  });

  it("follows the next page of issue comments", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-comments-"));
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      seen.push(url);
      if (url.includes("/issues/7/comments") && url.includes("page=2")) {
        return new Response(JSON.stringify([
          { id: 2, html_url: "https://github.com/acme/widget/issues/7#issuecomment-2", body: "page two" },
        ]), { status: 200 });
      }
      if (url.includes("/issues/7/comments")) {
        const comments = Array.from({ length: 100 }, (_, index) => ({
          id: index + 10,
          html_url: `https://github.com/acme/widget/issues/7#issuecomment-${index + 10}`,
          body: "page one",
        }));
        return new Response(JSON.stringify(comments), {
          status: 200,
          headers: { link: '<https://api.github.com/repos/acme/widget/issues/7/comments?page=2>; rel="next"' },
        });
      }
      return new Response(JSON.stringify([
        { number: 7, html_url: "https://github.com/acme/widget/issues/7", body: "issue" },
      ]), { status: 200 });
    };
    const outFile = path.join(dir, "out.jsonl");
    const result = await collectGitHub({
      repo: "acme/widget",
      outFile,
      limit: 200,
      fetchImpl,
    });
    expect(seen.some((url) => url.includes("/comments") && url.includes("page=2"))).toBe(true);
    expect(result.written).toBe(102);
    expect(fs.readFileSync(outFile, "utf8")).toContain("comment-2");
  });

  it("follows a base-path redirect and a redirect stub to the moved page", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-basepath-"));
    fs.writeFileSync(path.join(dir, "threads.jsonl"), JSON.stringify({
      id: "example/docs#1",
      url: "https://github.com/example/docs/pull/1",
      kind: "pull",
      body: "See https://docs.example.org/widget/guide.html and https://docs.example.org/widget/install.html",
    }));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "jsonl", id: "discussions", file: "./threads.jsonl" }],
    }));
    fs.mkdirSync(path.join(dir, "base"));
    fs.writeFileSync(path.join(dir, "base", "guide.html"), "<h1 id='guide'>Guide</h1>");
    fs.writeFileSync(path.join(dir, "base", "install.html"), "<h1 id='install'>Install</h1>");
    fs.mkdirSync(path.join(dir, "head", "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "head", "docs", "guide.html"), "<h1 id='guide'>Guide</h1>");
    fs.writeFileSync(path.join(dir, "head", "docs", "install.html"), "<h1 id='install'>Install</h1>");
    fs.writeFileSync(path.join(dir, "head", "guide.html"), `<!doctype html><title>Redirecting…</title>
      <link rel="canonical" href="/widget/docs/guide.html">
      <meta http-equiv="refresh" content="0; url=/widget/docs/guide.html">`);
    fs.writeFileSync(path.join(dir, "head", "redirects.json"), JSON.stringify({
      "/install.html": "/widget/docs/install.html",
    }));
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-27T00:00:00.000Z",
    });
    expect(report.summary.newFailures).toBe(0);
    expect(report.summary.compatible).toBe(2);
    expect(report.findings.every((finding) => finding.head.redirected)).toBe(true);
  });

  it("treats a protocol-relative redirect as an unverified cross-site hop", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-proto-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/old/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "x"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "old.html"), "<h1>old</h1>");
      fs.writeFileSync(path.join(dir, side, "x", "index.html"), "<h1>x</h1>");
    }
    fs.writeFileSync(path.join(dir, "head", "redirects.json"), JSON.stringify({
      "old/": "//evil.example/widget/x/",
    }));
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.findings[0]?.verdict).toBe("unknown");
    expect(report.findings[0]?.head.reason).toBe("Cross-site redirect is not verified");
  });

  it("refuses a redirects path that escapes the build directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-escape-"));
    fs.writeFileSync(path.join(dir, "outside.json"), JSON.stringify({ "install/": "gone/" }));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/install/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
      redirects: "../outside.json",
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1>Install</h1>");
    }
    expect(() => runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    })).toThrow(/escapes the build directory/);
  });

  it("refuses a redirects symlink that escapes the build directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-rlink-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "blg-secret-"));
    fs.writeFileSync(path.join(outside, "secret.json"), JSON.stringify({ token: "SUPER_SECRET_VALUE_DO_NOT_LEAK" }));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/install/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1>Install</h1>");
    }
    fs.symlinkSync(path.join(outside, "secret.json"), path.join(dir, "head", "redirects.json"));
    expect(() => runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    })).toThrow(/escapes/);
  });

  it("does not leak redirect file contents when JSON is invalid", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-leak-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/install/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1>Install</h1>");
    }
    fs.writeFileSync(path.join(dir, "head", "redirects.json"), "SUPER_SECRET_VALUE_DO_NOT_LEAK");
    try {
      runCheck({
        configPath: path.join(dir, "config.json"),
        baseDir: path.join(dir, "base"),
        headDir: path.join(dir, "head"),
        now: "2026-12-26T00:00:00.000Z",
      });
      throw new Error("expected invalid redirects to fail");
    } catch (error) {
      expect((error as Error).message).toContain("invalid JSON");
      expect((error as Error).message).not.toContain("SUPER_SECRET_VALUE_DO_NOT_LEAK");
    }
  });

  it("does not leak config file contents when JSON is invalid", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-cfg-leak-"));
    fs.writeFileSync(path.join(dir, "config.json"), "SUPER_SECRET_VALUE_DO_NOT_LEAK");
    fs.mkdirSync(path.join(dir, "base"));
    fs.mkdirSync(path.join(dir, "head"));
    try {
      runCheck({
        configPath: path.join(dir, "config.json"),
        baseDir: path.join(dir, "base"),
        headDir: path.join(dir, "head"),
        now: "2026-12-28T00:00:00.000Z",
      });
      throw new Error("expected invalid config to fail");
    } catch (error) {
      expect((error as Error).message).toContain("invalid JSON");
      expect((error as Error).message).not.toContain("SUPER_SECRET_VALUE_DO_NOT_LEAK");
    }
  });

  it("rejects a parent-segment redirect that leaves the site prefix", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-dotdot-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/old/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "old"), { recursive: true });
      fs.mkdirSync(path.join(dir, side, "new"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "old", "index.html"), "<h1>old</h1>");
      fs.writeFileSync(path.join(dir, side, "new", "index.html"), "<h1>new</h1>");
    }
    for (const target of ["../new/", "%2e%2e/new/"]) {
      fs.writeFileSync(path.join(dir, "head", "redirects.json"), JSON.stringify({ "old/": target }));
      const report = runCheck({
        configPath: path.join(dir, "config.json"),
        baseDir: path.join(dir, "base"),
        headDir: path.join(dir, "head"),
        now: "2026-12-28T00:00:00.000Z",
      });
      expect(report.findings[0]?.verdict).toBe("unknown");
      expect(report.findings[0]?.head.reason).toBe("Redirect leaves the site root");
      expect(report.findings[0]?.head.finalUrl).not.toBe("/new/");
    }
  });

  it("follows a relative redirect that stays inside the site", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-dotdot-inside-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[old](https://docs.example.org/widget/old/) and [moved](https://docs.example.org/widget/moved/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "old"), { recursive: true });
      fs.mkdirSync(path.join(dir, side, "new"), { recursive: true });
      fs.mkdirSync(path.join(dir, side, "moved"), { recursive: true });
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "new", "index.html"), "<h1 id='new'>New</h1>");
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1 id='install'>Install</h1>");
    }
    fs.writeFileSync(path.join(dir, "base", "old", "index.html"), "<h1>old</h1>");
    fs.writeFileSync(path.join(dir, "base", "moved", "index.html"), "<h1>moved</h1>");
    fs.writeFileSync(path.join(dir, "head", "old", "index.html"), `<!doctype html><title>Redirecting…</title>
      <link rel="canonical" href="../new/">
      <meta http-equiv="refresh" content="0; url=../new/">`);
    fs.writeFileSync(path.join(dir, "head", "redirects.json"), JSON.stringify({
      "moved/": "docs/../install/",
    }));
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-28T00:00:00.000Z",
    });
    expect(report.summary.compatible).toBe(2);
    expect(report.summary.newFailures).toBe(0);
    expect(report.findings.every((finding) => finding.head.redirected)).toBe(true);
  });

  it("accepts a site-relative redirect that omits the site path prefix", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-unprefixed-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/install.html)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "docs"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install.html"), "<h1>Install</h1>");
      fs.writeFileSync(path.join(dir, side, "docs", "install.html"), "<h1>Install</h1>");
    }
    fs.writeFileSync(path.join(dir, "head", "redirects.json"), JSON.stringify({
      "/install.html": "/docs/install.html",
    }));
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-28T00:00:00.000Z",
    });
    expect(report.summary.compatible).toBe(1);
    expect(report.findings[0]?.head.redirected).toBe(true);
    expect(report.findings[0]?.head.finalUrl).toBe("/docs/install.html");
  });

  it("indexes HTML pages reached through in-tree symlinks", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-symlink-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[file](https://docs.example.org/widget/alias.html) and [dir](https://docs.example.org/widget/linked/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "real"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "real", "page.html"), "<h1 id='page'>Page</h1>");
      fs.writeFileSync(path.join(dir, side, "real", "index.html"), "<h1 id='dir'>Dir</h1>");
      fs.symlinkSync(path.join(dir, side, "real", "page.html"), path.join(dir, side, "alias.html"));
      fs.symlinkSync(path.join(dir, side, "real"), path.join(dir, side, "linked"));
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.compatible).toBe(2);
    expect(report.summary.newFailures).toBe(0);
  });

  it("indexes a directory through both its path and an in-tree symlink", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-symlink-both-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[real](https://docs.example.org/widget/real/page.html) and [alias](https://docs.example.org/widget/linked/page.html)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "real"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "real", "page.html"), "<h1 id='page'>Page</h1>");
      fs.symlinkSync(path.join(dir, side, "real"), path.join(dir, side, "linked"));
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-28T00:00:00.000Z",
    });
    expect(report.summary.compatible).toBe(2);
    expect(report.summary.newFailures).toBe(0);
    expect(report.findings.map((finding) => finding.verdict)).toEqual(["compatible", "compatible"]);
  });

  it("stops on a directory symlink cycle and still indexes that directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-symlink-cycle-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[page](https://docs.example.org/widget/nested/page.html)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "nested"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "nested", "page.html"), "<h1 id='page'>Page</h1>");
      fs.symlinkSync("..", path.join(dir, side, "nested", "loop"));
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-28T00:00:00.000Z",
    });
    expect(report.summary.compatible).toBe(1);
    expect(report.summary.newFailures).toBe(0);
  });

  it("reads an in-tree Markdown symlink and skips one that escapes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-mdlink-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "blg-mdout-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "real.md"), "[x](https://docs.example.org/widget/install/)\n");
    fs.symlinkSync(path.join(dir, "guide", "real.md"), path.join(dir, "guide", "alias.md"));
    fs.writeFileSync(path.join(outside, "secret.md"), "[x](https://docs.example.org/widget/secret/)\n");
    fs.symlinkSync(path.join(outside, "secret.md"), path.join(dir, "guide", "leak.md"));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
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
    expect(report.summary.references).toBe(2);
    expect(report.coverage.sources[0]?.skipped).toBe(1);
    expect(report.findings.some((finding) => finding.target.includes("/secret/"))).toBe(false);
  });

  it("follows an 8-hop redirect chain and rejects a ninth hop", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-hops-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/h0/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    const writeChain = (side: string, hops: number) => {
      const rules: Record<string, string> = {};
      for (let index = 0; index < hops; index += 1) rules[`h${index}/`] = `h${index + 1}/`;
      fs.mkdirSync(path.join(dir, side, `h${hops}`), { recursive: true });
      fs.writeFileSync(path.join(dir, side, `h${hops}`, "index.html"), "<h1>ok</h1>");
      fs.writeFileSync(path.join(dir, side, "redirects.json"), JSON.stringify(rules));
    };
    writeChain("base", 8);
    writeChain("head", 8);
    const allowed = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(allowed.findings[0]?.base.state).toBe("valid");
    expect(allowed.summary.compatible).toBe(1);

    writeChain("head", 9);
    const blocked = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(blocked.findings[0]?.head.state).toBe("unknown");
    expect(blocked.findings[0]?.head.reason).toBe("Redirect chain exceeds 8 hops");
    expect(blocked.summary.unknown).toBe(1);
  });

  it("rejects site credentials, duplicate source ids, and a Markdown root that is a file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-config-"));
    fs.writeFileSync(path.join(dir, "empty.jsonl"), "");
    fs.writeFileSync(path.join(dir, "guide.md"), "[x](https://docs.example.org/widget/)\n");
    fs.writeFileSync(path.join(dir, "creds.json"), JSON.stringify({
      site: "https://user:secret@docs.example.org/widget/",
      sources: [{ type: "jsonl", id: "empty", file: "./empty.jsonl" }],
    }));
    fs.writeFileSync(path.join(dir, "dup.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [
        { type: "jsonl", id: "same", file: "./empty.jsonl" },
        { type: "jsonl", id: "same", file: "./empty.jsonl" },
      ],
    }));
    fs.writeFileSync(path.join(dir, "file-root.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide.md" }],
    }));
    fs.mkdirSync(path.join(dir, "base"));
    fs.mkdirSync(path.join(dir, "head"));
    const options = { baseDir: path.join(dir, "base"), headDir: path.join(dir, "head") };
    expect(() => runCheck({ ...options, configPath: path.join(dir, "creds.json") })).toThrow("must not include credentials");
    expect(() => runCheck({ ...options, configPath: path.join(dir, "dup.json") })).toThrow("Duplicate source id same");
    expect(() => runCheck({ ...options, configPath: path.join(dir, "file-root.json") })).toThrow("is not a directory");
  });

  it("skips Markdown under node_modules and .git, and reads .markdown files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-nm-"));
    fs.mkdirSync(path.join(dir, "guide", "node_modules", "pkg"), { recursive: true });
    fs.mkdirSync(path.join(dir, "guide", ".git"), { recursive: true });
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/install/)\n");
    fs.writeFileSync(path.join(dir, "guide", "notes.markdown"), "[y](https://docs.example.org/widget/install/)\n");
    fs.writeFileSync(path.join(dir, "guide", "node_modules", "pkg", "readme.md"), "[z](https://docs.example.org/widget/gone/)\n");
    fs.writeFileSync(path.join(dir, "guide", ".git", "hidden.md"), "[w](https://docs.example.org/widget/gone/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "install"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "install", "index.html"), "<h1>i</h1>");
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.references).toBe(2);
    expect(report.findings.map((finding) => finding.target)).toEqual(["https://docs.example.org/widget/install/"]);
    expect(report.coverage.sources[0]?.skipped).toBe(2);
  });

  it("indexes uppercase .HTML pages", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-html-case-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/page.HTML)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side));
      fs.writeFileSync(path.join(dir, side, "page.HTML"), "<h1>page</h1>");
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.compatible).toBe(1);
    expect(report.summary.newFailures).toBe(0);
  });

  it("refuses to resume collection when the output file is missing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-resume-missing-"));
    const stateFile = path.join(dir, "state.json");
    fs.writeFileSync(stateFile, JSON.stringify({ page: 2, written: 1 }));
    await expect(collectGitHub({
      repo: "acme/widget",
      outFile: path.join(dir, "missing.jsonl"),
      limit: 10,
      stateFile,
      fetchImpl: async () => new Response("[]", { status: 200 }),
    })).rejects.toThrow("Cannot resume collection");
  });

  it("reports an invalid collection state file cleanly", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-bad-state-"));
    const stateFile = path.join(dir, "state.json");
    fs.writeFileSync(stateFile, "{not json");
    await expect(collectGitHub({
      repo: "acme/widget",
      outFile: path.join(dir, "out.jsonl"),
      limit: 10,
      stateFile,
      fetchImpl: async () => new Response("[]", { status: 200 }),
    })).rejects.toThrow("Collection state file is invalid");
  });

  it("fills a missing GitHub html_url so the snapshot stays readable", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-nourl-"));
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes("/comments")) return new Response("[]", { status: 200 });
      return new Response(JSON.stringify([{ number: 4, body: "no url" }]), { status: 200 });
    };
    const outFile = path.join(dir, "out.jsonl");
    await collectGitHub({ repo: "acme/widget", outFile, limit: 10, fetchImpl });
    const row = JSON.parse(fs.readFileSync(outFile, "utf8")) as { url: string };
    expect(row.url).toBe("https://github.com/acme/widget/issues/4");
  });
});
