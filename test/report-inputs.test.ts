import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCheck } from "../src/check.js";
import { writeReport } from "../src/report.js";
import { tempDir } from "./temp-dir.js";

function fixture() {
  const dir = tempDir("report-input");
  const configPath = path.join(dir, "config.json");
  const baseDir = path.resolve("examples/demo/base");
  const headDir = path.resolve("examples/demo/head");
  const site = "https://localhost/widget/";
  fs.writeFileSync(configPath, JSON.stringify({ site, sources: [{ id: "guide", type: "markdown", root: "." }] }));
  fs.writeFileSync(path.join(dir, "guide.md"), `[install](${site}install/)`);
  return { dir, configPath, baseDir, headDir, site };
}

describe("reports inside a Markdown source", () => {
  it.each(["cli", "action"])("keeps coverage and failures stable on repeated %s checks", (entry) => {
    const { dir, configPath, baseDir, headDir, site } = fixture();
    const output = entry === "cli" ? "custom" : "backlink-guard-report";
    const outDir = path.join(dir, output);
    fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, "notes.md"), `[token](${site}api/#token)`);
    fs.writeFileSync(path.join(dir, "report.md"), `[FAQ](${site}faq/)`);
    const run = () => {
      const args = entry === "cli" ? ["check", "--config", configPath, "--base", baseDir, "--head", headDir, "--out", output] : [];
      const result = spawnSync(process.execPath, [path.resolve("dist", entry + ".js"), ...args], {
        cwd: dir, encoding: "utf8", env: { INPUT_CONFIG: configPath, INPUT_BASE: baseDir, INPUT_HEAD: headDir },
      });
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      const { summary, coverage, findings } = JSON.parse(fs.readFileSync(path.join(outDir, "report.json"), "utf8"));
      return { summary, coverage, findings };
    };
    const first = run();
    expect(first.summary).toMatchObject({ references: 3, newFailures: 1, fixed: 1, compatible: 1 });
    expect(run()).toEqual(first);
  });

  it("recognizes the current report through directory and file aliases", () => {
    const { dir, ...options } = fixture();
    const outDir = path.join(dir, "reports");
    fs.symlinkSync(dir, path.join(dir, "alias"), "dir");
    const first = runCheck({ ...options, outDir });
    const { markdownPath } = writeReport(first, outDir);
    fs.symlinkSync(markdownPath, path.join(dir, "copy.md"));
    const second = runCheck({ ...options, outDir: path.join(dir, "alias/reports") });
    expect(second.summary).toEqual(first.summary);
    expect(second.coverage).toEqual(first.coverage);
  });

  it("protects an existing Markdown source where the report would be written", () => {
    const { dir, ...options } = fixture();
    fs.writeFileSync(path.join(dir, "report.md"), "# BacklinkGuard report\n\nMy own document");
    expect(() => runCheck({ ...options, outDir: dir })).toThrow(/report.md.*source/i);
  });

  it.each(["config", "jsonl"])("protects the %s input if it overlaps report.json", (type) => {
    const { dir, configPath, site, ...options } = fixture();
    const output = path.join(dir, "report.json");
    if (type === "config") {
      fs.renameSync(configPath, output);
    } else {
      fs.writeFileSync(output, "");
      fs.writeFileSync(configPath, JSON.stringify({ site, sources: [{ id: "items", type: "jsonl", file: "report.json" }] }));
    }
    expect(() => runCheck({ ...options, configPath: type === "config" ? output : configPath, outDir: dir }))
      .toThrow(/report.json.*input/i);
  });
});

it.each(["symlink", "hardlink", "directory"])("checks both outputs before replacing files if report.md is a %s", (type) => {
  const { dir, ...options } = fixture();
  const report = runCheck(options);
  const json = path.join(dir, "report.json");
  const markdown = path.join(dir, "report.md");
  const source = path.join(dir, "guide.md");
  const original = fs.readFileSync(source, "utf8");
  fs.writeFileSync(json, "previous report");
  if (type === "symlink") fs.symlinkSync(source, markdown);
  else if (type === "hardlink") fs.linkSync(source, markdown);
  else fs.mkdirSync(markdown);
  expect(() => writeReport(report, dir)).toThrow(/report.md.*regular file/);
  expect(fs.readFileSync(json, "utf8")).toBe("previous report");
  expect(fs.readFileSync(source, "utf8")).toBe(original);
});

it("excludes a previous report even if it had no references", () => {
  const { dir, ...options } = fixture();
  fs.writeFileSync(path.join(dir, "guide.md"), "");
  const first = runCheck({ ...options, outDir: dir });
  expect(first.summary.empty).toBe(true);
  writeReport(first, dir);
  expect(runCheck({ ...options, outDir: dir }).coverage).toEqual(first.coverage);
});
