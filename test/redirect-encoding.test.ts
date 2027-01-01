import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../src/check.js";

const root = path.resolve(".");
const fixtures: string[] = [];

afterEach(() => {
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture(kind: "rules" | "html", target: string, side = "head") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-redirect-encoding-"));
  fixtures.push(dir);
  fs.mkdirSync(path.join(dir, "guide"));
  fs.writeFileSync(path.join(dir, "guide", "links.md"),
    "[old](https://docs.example.org/widget/old/) [ok](https://docs.example.org/widget/ok/)\n");
  const configPath = path.join(dir, "config.json");
  fs.writeFileSync(configPath, JSON.stringify({
    site: "https://docs.example.org/widget/",
    sources: [{ type: "markdown", id: "guide", root: "./guide" }],
  }));
  for (const build of ["base", "head"]) {
    for (const route of ["old", "ok", "moved"]) {
      fs.mkdirSync(path.join(dir, build, route), { recursive: true });
      fs.writeFileSync(path.join(dir, build, route, "index.html"), "<h1 id='valid anchor'>Page</h1>");
    }
  }
  if (kind === "rules") {
    fs.writeFileSync(path.join(dir, side, "redirects.json"), JSON.stringify({ "old/": target }));
  } else {
    fs.writeFileSync(path.join(dir, side, "old", "index.html"),
      `<title>Redirecting</title><meta http-equiv="refresh" content="0; url=${target}">`);
  }
  return { dir, configPath, baseDir: path.join(dir, "base"), headDir: path.join(dir, "head") };
}

describe.each(["rules", "html"] as const)("%s redirect encoding", (kind) => {
  it.each([
    "/moved%ZZ/",
    "https://docs.example.org/widget/moved%ZZ/",
    "/moved/#bad%ZZ",
    "/moved/#%E0%A4",
  ])("reports %s as unknown and continues checking other references", (target) => {
    const report = runCheck(fixture(kind, target));
    expect(report.summary).toMatchObject({ references: 2, unknown: 1, compatible: 1, newFailures: 0 });
    const finding = report.findings.find((item) => item.target.endsWith("/old/"));
    expect(finding?.head).toEqual({
      state: "unknown",
      reason: "Redirect target contains illegal URL encoding",
      hops: ["/old/"],
      finalUrl: null,
      redirected: true,
    });
  });

  it("reports a malformed baseline redirect as unknown", () => {
    const report = runCheck(fixture(kind, "/moved/#bad%ZZ", "base"));
    expect(report.summary).toMatchObject({ unknown: 1, compatible: 1, newFailures: 0 });
    expect(report.findings.find((item) => item.target.endsWith("/old/"))?.base.state).toBe("unknown");
  });

  it("still resolves a correctly encoded anchor", () => {
    const report = runCheck(fixture(kind, "/moved/#valid%20anchor"));
    expect(report.summary).toMatchObject({ unknown: 0, compatible: 2, newFailures: 0 });
  });
});

it.each([
  { entry: "cli", kind: "rules" },
  { entry: "cli", kind: "html" },
  { entry: "action", kind: "rules" },
  { entry: "action", kind: "html" },
] as const)("writes an unknown finding through $entry for $kind redirects", ({ entry, kind }) => {
  const { dir, configPath, baseDir, headDir } = fixture(kind, "/moved/#bad%ZZ");
  const args = entry === "cli" ? ["check", "--config", configPath, "--base", baseDir, "--head", headDir,
    "--out", "report", "--fail-on", "new"] : [];
  const summary = path.join(dir, "summary.md");
  const outputs = path.join(dir, "outputs.txt");
  const result = spawnSync(process.execPath, [path.join(root, `dist/${entry}.js`), ...args], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      INPUT_BASE: baseDir, INPUT_HEAD: headDir, INPUT_CONFIG: configPath,
      "INPUT_FAIL-ON": "new", "INPUT_MAX-UNKNOWN-RATIO": "",
      GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: outputs,
    },
  });
  expect(result.status, result.stderr).toBe(0);
  const out = path.join(dir, entry === "cli" ? "report" : "backlink-guard-report");
  const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
  expect(report.summary).toMatchObject({ references: 2, unknown: 1, compatible: 1, newFailures: 0 });
  expect(fs.readFileSync(path.join(out, "report.md"), "utf8")).toContain("Redirect target contains illegal URL encoding");
  if (entry === "action") {
    expect(fs.readFileSync(summary, "utf8")).toContain("Redirect target contains illegal URL encoding");
    expect(fs.readFileSync(outputs, "utf8")).toContain("new-failures=0");
  }
});
