import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./temp-dir.js";

const root = path.resolve(".");

function copyRepo(dir: string) {
  for (const relative of ["package.json", "package-lock.json", "README.md", "examples/pr-check.yml", "docs/handoff.md"]) {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, relative), target);
  }
}

function version(args: string[]) {
  return spawnSync(process.execPath, [path.join(root, "scripts/version.mjs"), ...args], { cwd: root, encoding: "utf8" });
}

describe("version consistency", () => {
  it("passes for the current repository", () => {
    const result = version(["check"]);
    expect(result.status).toBe(0);
    const tagged = version(["check", "--tag", "v0.1.5"]);
    expect(tagged.status).toBe(0);
  });

  it("fails when a copied tree has a mismatched version", () => {
    const dir = tempDir("version-mismatch");
    copyRepo(dir);
    fs.writeFileSync(path.join(dir, "README.md"), fs.readFileSync(path.join(dir, "README.md"), "utf8").replaceAll("v0.1.5", "v0.1.4"));
    const result = version(["check", "--root", dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("README.md");
  });

  it.each(["\n", "\r\n"])("syncs every target and keeps historical notes with %j endings", (eol) => {
    const dir = tempDir("version-sync");
    copyRepo(dir);
    const lockPath = path.join(dir, "package-lock.json");
    fs.writeFileSync(lockPath, fs.readFileSync(lockPath, "utf8").replace(/\r?\n/g, eol));
    const before = fs.readFileSync(path.join(dir, "docs/handoff.md"), "utf8");
    expect(before).toContain("v0.1.0 release");
    const result = version(["sync", "0.1.6", "--root", dir]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version).toBe("0.1.6");
    const lock = JSON.parse(fs.readFileSync(path.join(dir, "package-lock.json"), "utf8"));
    expect(lock.version).toBe("0.1.6");
    expect(lock.packages[""].version).toBe("0.1.6");
    expect(fs.readFileSync(lockPath, "utf8").includes("\r\n")).toBe(eol === "\r\n");
    expect(fs.readFileSync(path.join(dir, "README.md"), "utf8")).toContain("github:fa233333/backlink-guard#v0.1.6");
    expect(fs.readFileSync(path.join(dir, "examples/pr-check.yml"), "utf8")).toContain("fa233333/backlink-guard@v0.1.6");
    const handoff = fs.readFileSync(path.join(dir, "docs/handoff.md"), "utf8");
    expect(handoff).toContain("Current tag is v0.1.6");
    expect(handoff).toContain("v0.1.0 release");
    expect(version(["check", "--root", dir]).status).toBe(0);
  });

  it("writes nothing when a sync target is missing", () => {
    const dir = tempDir("version-missing");
    copyRepo(dir);
    const before = fs.readFileSync(path.join(dir, "package.json"), "utf8");
    fs.unlinkSync(path.join(dir, "README.md"));
    const result = version(["sync", "0.1.6", "--root", dir]);
    expect(result.status).toBe(1);
    expect(fs.readFileSync(path.join(dir, "package.json"), "utf8")).toBe(before);
  });

  it("prints the package version", () => {
    const result = spawnSync(process.execPath, ["dist/cli.js", "--version"], { cwd: root, encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version);
  });
});
