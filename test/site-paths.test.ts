import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { runCheck } from "../src/check.js";
import { loadConfig } from "../src/config.js";

function fixture(site = "https://docs.example.org/widget/") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-paths-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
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
