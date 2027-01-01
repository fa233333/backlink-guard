import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCheck } from "../src/check.js";
import type { SiteIndex } from "../src/html-index.js";
import { resolveReference } from "../src/resolve.js";
import { tempDir } from "./temp-dir.js";

const site = new URL("https://docs.example.org/widget/");
const index: SiteIndex = {
  root: "/",
  pages: new Map([["/setup/", [{
    file: "setup/index.html", title: "Setup", redirectTo: null,
    anchors: new Set(["linux", "literal:~:text=Linux"]),
  }]]]),
};

function resolve(fragment: string, rules = new Map<string, string>(), route = "setup/") {
  return resolveReference(new URL(route + fragment, site).href, site, index, { rules, file: null });
}

describe("browser fragment fallback", () => {
  it.each(["#top", "#TOP", "#ToP", "#%74op", "#"])("accepts the page-top fragment %s", (fragment) => {
    expect(resolve(fragment).state).toBe("valid");
  });

  it.each(["#linux:~:text=Linux", "#linux:~:text=Linux&text=setup", "#linux:~:text=%ZZ"])(
    "checks the element fallback separately from the directive in %s", (fragment) => {
      expect(resolve(fragment).state).toBe("valid");
    },
  );

  it("keeps an encoded directive delimiter as part of the element id", () => {
    expect(resolve("#literal%3A~%3Atext=Linux").state).toBe("valid");
  });

  it.each(["#:~:text=Linux", "#missing:~:text=Linux"])("leaves unverified text matching in %s unknown", (fragment) => {
    expect(resolve(fragment)).toMatchObject({ state: "unknown", reason: "Text fragment matching is not verified offline" });
  });

  it.each(["#missing", "#töp", "#missing:~:other=value"])("still reports the missing element in %s", (fragment) => {
    expect(resolve(fragment).state).toBe("missing-anchor");
  });

  it("checks that the page exists before accepting top or text directives", () => {
    expect(resolve("#top", undefined, "missing/").state).toBe("missing-page");
    expect(resolve("#:~:text=Linux", undefined, "missing/").state).toBe("missing-page");
  });

  it("preserves a text directive through a redirect and replaces it with an explicit fragment", () => {
    expect(resolve("#:~:text=Linux", new Map([["/old/", "/setup/"]]), "old/").state).toBe("unknown");
    expect(resolve("#:~:text=Linux", new Map([["/old/", "/setup/#linux"]]), "old/").state).toBe("valid");
    expect(resolve("#missing", new Map([["/old/", "/setup/#linux:~:text=Linux"]]), "old/").state).toBe("valid");
    expect(resolve("#:~:text=Linux", new Map([["/old/", "/setup/#"]]), "old/").state).toBe("valid");
  });
});

function fixture() {
  const dir = tempDir("fragments");
  fs.mkdirSync(path.join(dir, "guide"));
  fs.writeFileSync(path.join(dir, "guide", "links.md"),
    "[top](https://docs.example.org/widget/setup/#top) [linux](https://docs.example.org/widget/setup/#linux:~:text=Linux)");
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
    site: site.href, sources: [{ type: "markdown", id: "guide", root: "./guide" }],
  }));
  for (const side of ["base", "head"]) {
    fs.mkdirSync(path.join(dir, side, "setup"), { recursive: true });
    fs.writeFileSync(path.join(dir, side, "setup", "index.html"), "<h1 id='linux'>Linux</h1>");
  }
  return { dir, configPath: path.join(dir, "config.json"), baseDir: path.join(dir, "base"), headDir: path.join(dir, "head") };
}

it("suggests a moved page for page-top and element-plus-text fragments", () => {
  const { configPath, baseDir, headDir } = fixture();
  fs.mkdirSync(path.join(headDir, "new"));
  fs.renameSync(path.join(headDir, "setup"), path.join(headDir, "new", "setup"));
  const report = runCheck({ configPath, baseDir, headDir });
  expect(report.summary.newFailures).toBe(2);
  for (const finding of report.findings) {
    expect(finding.suggestion).toContain("https://docs.example.org/widget/new/setup/");
  }
});

it.each(["cli", "action"])("checks browser fragment fallbacks through the compiled %s", (entry) => {
  const { dir, configPath, baseDir, headDir } = fixture();
  const report = runCheck({ configPath, baseDir, headDir, now: "2027-01-01T00:00:00.000Z" });
  expect(report.summary).toMatchObject({ compatible: 2, historical: 0, newFailures: 0 });
  const result = spawnSync(process.execPath, [path.resolve(`dist/${entry}.js`), ...(entry === "cli" ? [
    "check", "--config", configPath, "--base", baseDir, "--head", headDir, "--out", "report", "--fail-on", "new",
  ] : [])], {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, INPUT_CONFIG: configPath, INPUT_BASE: baseDir, INPUT_HEAD: headDir,
      "INPUT_FAIL-ON": "new", "INPUT_MAX-UNKNOWN-RATIO": "" },
  });
  expect(result.status, result.stderr).toBe(0);
  const out = entry === "cli" ? "report" : "backlink-guard-report";
  expect(JSON.parse(fs.readFileSync(path.join(dir, out, "report.json"), "utf8")).summary).toMatchObject({ compatible: 2 });
});
