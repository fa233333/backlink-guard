import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyPolicy,
  evaluatePolicy,
  exitCodeForPolicy,
  parseCheckPolicy,
  parseFailOn,
  parseMaxUnknownRatio,
  runCheck,
} from "../src/check.js";
import { GuardError } from "../src/types.js";

const demo = path.resolve("examples/demo");

function check(head: string) {
  return runCheck({
    configPath: path.join(demo, "config.json"),
    baseDir: path.join(demo, "base"),
    headDir: path.join(demo, head),
    now: "2026-12-26T00:00:00.000Z",
  });
}

function writeSite(dir: string, pages: Record<string, string>) {
  for (const [relative, html] of Object.entries(pages)) {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  }
}

describe("fail-on parsing", () => {
  it("accepts combinations and counts duplicates once", () => {
    expect(parseFailOn(undefined)).toEqual([]);
    expect(parseFailOn("")).toEqual([]);
    expect(parseFailOn("new")).toEqual(["new"]);
    expect(parseFailOn("empty,new,new-unknown,unknown,new")).toEqual(["new", "new-unknown", "unknown", "empty"]);
    expect(parseFailOn("new,new-unknown")).toEqual(["new", "new-unknown"]);
  });

  it("rejects malformed and unknown values", () => {
    for (const value of ["yes", "new,", ",unknown", "NEW", "new, unknown", "new unknown", ",new", "new,,unknown"]) {
      expect(() => parseFailOn(value)).toThrow(GuardError);
    }
  });
});

describe("unknown ratio parsing", () => {
  it("accepts decimals from 0 to 1", () => {
    expect(parseMaxUnknownRatio(undefined)).toBeNull();
    expect(parseMaxUnknownRatio("")).toBeNull();
    expect(parseMaxUnknownRatio("0")).toBe(0);
    expect(parseMaxUnknownRatio("0.14")).toBe(0.14);
    expect(parseMaxUnknownRatio("1")).toBe(1);
    expect(parseMaxUnknownRatio("1.0")).toBe(1);
  });

  it("rejects invalid thresholds", () => {
    for (const value of ["-0.1", "1.01", "10%", "NaN", "Infinity", "1e-1", ".5", "0."]) {
      expect(() => parseMaxUnknownRatio(value)).toThrow(GuardError);
    }
  });
});

describe("demo fail policies", () => {
  it("keeps the default report-only exit and fails on new", () => {
    const report = check("head");
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, undefined))).toBe(0);
    expect(exitCodeForPolicy(report, parseCheckPolicy("new", undefined))).toBe(1);
  });

  it("fails the fixed demo on unknown policies but not on new", () => {
    const report = check("head-fixed");
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, undefined))).toBe(0);
    expect(exitCodeForPolicy(report, parseCheckPolicy("new", undefined))).toBe(0);
    expect(exitCodeForPolicy(report, parseCheckPolicy("new-unknown", undefined))).toBe(1);
    expect(exitCodeForPolicy(report, parseCheckPolicy("unknown", undefined))).toBe(1);
    expect(exitCodeForPolicy(report, parseCheckPolicy("new,new-unknown", undefined))).toBe(1);
  });
});

describe("unknown transitions", () => {
  it("treats unknown on either side as unknown and not as new-unknown unless base was valid", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-base-unknown-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[x](https://docs.example.org/widget/page/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    fs.mkdirSync(path.join(dir, "base"));
    fs.writeFileSync(path.join(dir, "base", "redirects.json"), JSON.stringify({ "page/": "page/" }));
    writeSite(path.join(dir, "head"), { "page/index.html": "<h1>page</h1>" });
    const baseUnknown = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(baseUnknown.findings[0]?.base.state).toBe("unknown");
    expect(baseUnknown.findings[0]?.head.state).toBe("valid");
    expect(exitCodeForPolicy(baseUnknown, parseCheckPolicy("unknown", undefined))).toBe(1);
    expect(exitCodeForPolicy(baseUnknown, parseCheckPolicy("new-unknown", undefined))).toBe(0);

    const loopDir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-missing-unknown-"));
    fs.mkdirSync(path.join(loopDir, "guide"));
    fs.writeFileSync(path.join(loopDir, "guide", "a.md"), "[x](https://docs.example.org/widget/old/)\n");
    fs.writeFileSync(path.join(loopDir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    fs.mkdirSync(path.join(loopDir, "base"));
    fs.mkdirSync(path.join(loopDir, "head"));
    fs.writeFileSync(path.join(loopDir, "head", "redirects.json"), JSON.stringify({ "old/": "old/" }));
    const brokenUnknown = runCheck({
      configPath: path.join(loopDir, "config.json"),
      baseDir: path.join(loopDir, "base"),
      headDir: path.join(loopDir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(brokenUnknown.findings[0]?.base.state).toBe("missing-page");
    expect(brokenUnknown.findings[0]?.head.state).toBe("unknown");
    expect(exitCodeForPolicy(brokenUnknown, parseCheckPolicy("unknown", undefined))).toBe(1);
    expect(exitCodeForPolicy(brokenUnknown, parseCheckPolicy("new-unknown", undefined))).toBe(0);

    const bothDir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-both-unknown-"));
    fs.mkdirSync(path.join(bothDir, "guide"));
    fs.writeFileSync(path.join(bothDir, "guide", "a.md"), "[x](https://docs.example.org/widget/loop/)\n");
    fs.writeFileSync(path.join(bothDir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(bothDir, side));
      fs.writeFileSync(path.join(bothDir, side, "redirects.json"), JSON.stringify({ "loop/": "loop/" }));
    }
    const bothUnknown = runCheck({
      configPath: path.join(bothDir, "config.json"),
      baseDir: path.join(bothDir, "base"),
      headDir: path.join(bothDir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(bothUnknown.findings[0]?.verdict).toBe("unknown");
    expect(exitCodeForPolicy(bothUnknown, parseCheckPolicy("unknown", undefined))).toBe(1);
    expect(exitCodeForPolicy(bothUnknown, parseCheckPolicy("new-unknown", undefined))).toBe(0);
  });
});

describe("empty data and thresholds", () => {
  function emptyReport() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-empty-policy-"));
    fs.writeFileSync(path.join(dir, "empty.jsonl"), "");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "jsonl", id: "empty", file: "./empty.jsonl" }],
    }));
    fs.mkdirSync(path.join(dir, "base"));
    fs.mkdirSync(path.join(dir, "head"));
    return runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
  }

  it("does not let a ratio threshold fail an empty report", () => {
    const report = emptyReport();
    expect(report.coverage.scope.unknownRatio).toBeNull();
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, undefined))).toBe(0);
    expect(exitCodeForPolicy(report, parseCheckPolicy("empty", undefined))).toBe(1);
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, "0"))).toBe(0);
  });

  it("compares the demo unknown ratio against the threshold", () => {
    const report = check("head");
    expect(report.summary.unknown).toBe(1);
    expect(report.summary.references).toBe(7);
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, "0.14"))).toBe(1);
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, "0.15"))).toBe(0);
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, "1"))).toBe(0);
    expect(exitCodeForPolicy(report, parseCheckPolicy("new", "1"))).toBe(1);
  });

  it("passes when the unknown ratio equals the threshold", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-half-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[ok](https://docs.example.org/widget/ok/) [loop](https://docs.example.org/widget/loop/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "ok"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "ok", "index.html"), "<h1>ok</h1>");
      fs.writeFileSync(path.join(dir, side, "redirects.json"), JSON.stringify({ "loop/": "loop/" }));
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.coverage.scope.unknownRatio).toBe(0.5);
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, "0.5"))).toBe(0);
    expect(exitCodeForPolicy(report, parseCheckPolicy(undefined, "0.49"))).toBe(1);
  });

  it("counts multiple references to the same unknown target separately", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-multi-"));
    fs.mkdirSync(path.join(dir, "guide"));
    fs.writeFileSync(path.join(dir, "guide", "a.md"), "[one](https://docs.example.org/widget/loop/) and [two](https://docs.example.org/widget/loop/)\n[ok](https://docs.example.org/widget/ok/)\n");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      site: "https://docs.example.org/widget/",
      sources: [{ type: "markdown", id: "guide", root: "./guide" }],
    }));
    for (const side of ["base", "head"]) {
      fs.mkdirSync(path.join(dir, side, "ok"), { recursive: true });
      fs.writeFileSync(path.join(dir, side, "ok", "index.html"), "<h1>ok</h1>");
      fs.writeFileSync(path.join(dir, side, "redirects.json"), JSON.stringify({ "loop/": "loop/" }));
    }
    const report = runCheck({
      configPath: path.join(dir, "config.json"),
      baseDir: path.join(dir, "base"),
      headDir: path.join(dir, "head"),
      now: "2026-12-26T00:00:00.000Z",
    });
    expect(report.summary.references).toBe(3);
    expect(report.summary.unknown).toBe(2);
    expect(report.coverage.scope.unknownRatio).toBe(2 / 3);
  });
});

describe("applied policy", () => {
  it("records sorted fail-on values and failure reasons", () => {
    const report = applyPolicy(check("head-fixed"), parseCheckPolicy("unknown,new", undefined));
    expect(report.policy.failOn).toEqual(["new", "unknown"]);
    expect(report.policy.failures.length).toBeGreaterThan(0);
    expect(evaluatePolicy(report, parseCheckPolicy("unknown,new", undefined)).exitCode).toBe(1);
  });
});
