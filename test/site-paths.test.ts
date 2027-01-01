import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./temp-dir.js";
import { runCheck } from "../src/check.js";
import { loadConfig } from "../src/config.js";

function fixture(site = "https://docs.example.org/widget/") {
  const dir = tempDir("paths");
  const configPath = path.join(dir, "config.json");
  fs.writeFileSync(configPath, JSON.stringify({ site, sources: [{ type: "markdown", root: "guide", id: "guide" }] }));
  const baseDir = path.join(dir, "base");
  const headDir = path.join(dir, "head");
  const guide = path.join(dir, "guide");
  for (const root of [baseDir, headDir, guide]) fs.mkdirSync(root);
  return {
    configPath, headDir, baseDir,
    check(paths: string[]) {
      const text = paths.map((route) => `[docs](https://docs.example.org${route})`).join("\n");
      fs.writeFileSync(path.join(guide, "guide.md"), text);
      return runCheck({ configPath, baseDir, headDir });
    },
  };
}

describe("site paths and encodings", () => {
  it("counts malformed references only inside the exact configured prefix", () => {
    const report = fixture().check([
      "/widget/%ZZ", "/other/widget/%ZZ", "/widget-old/%ZZ", "/%77idget/%ZZ", "/widget%2F%ZZ",
    ]);
    expect(report.findings.map((finding) => finding.target).sort()).toEqual([
      "https://docs.example.org/%77idget/%ZZ",
      "https://docs.example.org/widget%2F%ZZ",
      "https://docs.example.org/widget/%ZZ",
    ]);
    expect(report.summary.unknown).toBe(3);
    expect(report.coverage.scope).toMatchObject({
      extracted: 5, checked: 3, outOfScope: 2, duplicates: 0, baseUnknown: 3, unknownRatio: 1,
    });
  });

  it("rejects malformed configuration paths instead of misclassifying all references", () => {
    const { configPath } = fixture("https://docs.example.org/%ZZ/");
    expect(() => loadConfig(configPath)).toThrow(/site.*encoding/i);
  });

  it("matches encoded redirect keys with and without the site prefix", () => {
    const { baseDir, headDir, check } = fixture("https://docs.example.org/my%20docs/");
    for (const name of ["old space", "C#"]) fs.writeFileSync(path.join(baseDir, name + ".html"), "<p>old</p>");
    fs.writeFileSync(path.join(headDir, "new.html"), "<p>new</p>");
    fs.writeFileSync(path.join(headDir, "redirects.json"), JSON.stringify({
      "/old%20space": "/new", "/my%20docs/C%23": "/new",
    }));
    const report = check(["/my%20docs/old%20space", "/my%20docs/C%23"]);
    expect(report.summary.compatible).toBe(2);
    expect(report.findings.every((finding) => finding.head.redirected)).toBe(true);
  });

  it("isolates conflicting decoded rules regardless of key order and accepts matching aliases", () => {
    const { baseDir, headDir, check } = fixture();
    for (const name of ["a", "b"]) fs.writeFileSync(path.join(baseDir, name + ".html"), "old");
    fs.writeFileSync(path.join(headDir, "ok.html"), "new");
    const aliases = [["/a", "/ok"], ["/%61", "/missing"], ["a", "/ok"]];
    for (const entries of [aliases, [...aliases].reverse(), aliases.slice(0, 2), aliases.slice(0, 2).reverse()]) {
      fs.writeFileSync(path.join(headDir, "redirects.json"), JSON.stringify({
        ...Object.fromEntries(entries), "/b": "/ok", "/%62": "/ok",
      }));
      const report = check(["/widget/a", "/widget/b"]);
      expect(report.findings[0]?.head).toMatchObject({ state: "unknown", reason: "Conflicting redirect targets" });
      expect(report.findings[1]?.verdict).toBe("compatible");
    }
  });

  it("matches a slashless root key and literal percent signs under a Unicode site prefix", () => {
    const { baseDir, headDir, check } = fixture("https://docs.example.org/中文/手册/");
    fs.writeFileSync(path.join(baseDir, "index.html"), "<p>home</p>");
    fs.writeFileSync(path.join(baseDir, "100%.html"), "<p>old</p>");
    fs.writeFileSync(path.join(headDir, "新版.html"), "<p>new</p>");
    fs.writeFileSync(path.join(headDir, "redirects.json"), JSON.stringify({
      "/中文/手册": "/新版", "/100%": "/新版",
    }));
    const report = check(["/中文/手册/", "/中文/手册/100%25"]);
    expect(report.summary.compatible).toBe(2);
    expect(report.findings.every((finding) => finding.head.finalUrl === "/新版")).toBe(true);
  });

  it("does not reinterpret a space-padded absolute URL outside the site as a local path", () => {
    const { baseDir, headDir, check } = fixture();
    fs.writeFileSync(path.join(baseDir, "old.html"), "<p>old</p>");
    fs.writeFileSync(path.join(headDir, "new.html"), "<p>new</p>");
    fs.writeFileSync(path.join(headDir, "redirects.json"), JSON.stringify({
      "/old": " https://docs.example.org/new ",
    }));
    const report = check(["/widget/old"]);
    expect(report.findings[0]?.head.reason).toBe("Redirect leaves the site root");
  });
});

describe("HTML redirect stubs", () => {
  it.each([
    "0; URL = '/widget/new;v=2#intro'",
    '0; url=&quot;/widget/new;v=2#intro&quot;',
    "0.5; /widget/new;v=2?url=/unrelated#intro",
    "0, URL=/widget/new;v=2#intro",
    "url=/widget/new;v=2#intro",
  ])("preserves the complete destination in %s", (content) => {
    const { baseDir, headDir, check } = fixture();
    fs.writeFileSync(path.join(baseDir, "old.html"), "original");
    fs.writeFileSync(path.join(headDir, "old.html"),
      `<title>Redirecting</title><meta http-equiv="refresh" content="${content}">`);
    fs.writeFileSync(path.join(headDir, "new;v=2.html"), '<p id="intro">Welcome</p>');
    const report = check(["/widget/old"]);
    expect(report.findings[0]?.head).toMatchObject({
      state: "valid", redirected: true, hops: ["/old", "/new;v=2#intro"],
    });
  });

  it("uses the first base href for relative refresh targets and checks the resulting origin", () => {
    const { baseDir, headDir, check } = fixture();
    fs.mkdirSync(path.join(headDir, "v2"));
    fs.writeFileSync(path.join(headDir, "v2/new.html"), "new page");
    for (const [name, base] of [["local", "v2/"], ["away", "https://other.example.org/"]] as const) {
      fs.writeFileSync(path.join(baseDir, name + ".html"), "original");
      fs.writeFileSync(path.join(headDir, name + ".html"), `
        <base target="_blank"><base href="${base}"><base href="ignored/">
        <link rel="canonical" href="new"><meta http-equiv="refresh" content="0; url=new">`);
    }
    const report = check(["/widget/local", "/widget/away"]);
    expect(report.findings.map(({ head }) => [head.state, head.finalUrl])).toEqual([
      ["unknown", "https://other.example.org/new"], ["valid", "/v2/new"],
    ]);
  });

  it("does not turn a delay-only refresh or an ordinary content page into a redirect", () => {
    const { baseDir, headDir, check } = fixture();
    for (const dir of [baseDir, headDir]) {
      fs.writeFileSync(path.join(dir, "reload.html"), '<title>Redirecting</title><meta http-equiv="refresh" content="60">');
      fs.writeFileSync(path.join(dir, "article.html"), '<title>Guide</title><meta http-equiv="refresh" content="0; /elsewhere">');
    }
    expect(check(["/widget/reload", "/widget/article"]).findings.map(({ head }) => head.redirected)).toEqual([false, false]);
  });
});
