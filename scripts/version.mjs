import fs from "node:fs";
import path from "node:path";

const VERSION = /^\d+\.\d+\.\d+$/;
const TAG = /^v\d+\.\d+\.\d+$/;

function parseArgs(argv) {
  const args = [...argv];
  const command = args.shift();
  let root = process.cwd();
  let tag;
  let version;
  while (args.length > 0) {
    const token = args.shift();
    if (token === "--root") {
      root = args.shift();
      if (!root) throw new Error("--root requires a directory");
      continue;
    }
    if (token === "--tag") {
      tag = args.shift();
      if (!tag) throw new Error("--tag requires a value");
      continue;
    }
    if (command === "sync" && version === undefined && token && !token.startsWith("--")) {
      version = token;
      continue;
    }
    throw new Error(`Unexpected argument ${token}`);
  }
  return { command, root: path.resolve(root), tag, version };
}

function readText(root, relative) {
  const file = path.join(root, relative);
  if (!fs.existsSync(file)) return { file: relative, missing: true, text: "" };
  return { file: relative, missing: false, text: fs.readFileSync(file, "utf8") };
}

function countMatches(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function collectTargets(root) {
  return {
    packageJson: readText(root, "package.json"),
    lockfile: readText(root, "package-lock.json"),
    readme: readText(root, "README.md"),
    example: readText(root, "examples/pr-check.yml"),
    handoff: readText(root, "docs/handoff.md"),
  };
}

function inspect(root, expectedTag) {
  const targets = collectTargets(root);
  const problems = [];
  if (targets.packageJson.missing) problems.push("package.json");
  let version = "";
  if (!targets.packageJson.missing) {
    try {
      const parsed = JSON.parse(targets.packageJson.text);
      if (typeof parsed.version !== "string" || !VERSION.test(parsed.version)) problems.push("package.json");
      else version = parsed.version;
    } catch {
      problems.push("package.json");
    }
  }

  if (targets.lockfile.missing) problems.push("package-lock.json");
  else {
    try {
      const lock = JSON.parse(targets.lockfile.text);
      if (lock.version !== version || lock.packages?.[""]?.version !== version) problems.push("package-lock.json");
    } catch {
      problems.push("package-lock.json");
    }
  }

  const readmeNpx = /github:fa233333\/backlink-guard#v\d+\.\d+\.\d+/g;
  const readmeAction = /fa233333\/backlink-guard@v\d+\.\d+\.\d+/g;
  const exampleAction = /fa233333\/backlink-guard@v\d+\.\d+\.\d+/g;
  const handoffTag = /Current tag is v\d+\.\d+\.\d+/g;

  if (targets.readme.missing || countMatches(targets.readme.text, readmeNpx) !== 1 || countMatches(targets.readme.text, readmeAction) !== 1) {
    problems.push("README.md");
  } else if (
    !targets.readme.text.includes(`github:fa233333/backlink-guard#v${version}`)
    || !targets.readme.text.includes(`fa233333/backlink-guard@v${version}`)
  ) {
    problems.push("README.md");
  }

  if (targets.example.missing || countMatches(targets.example.text, exampleAction) !== 1) {
    problems.push("examples/pr-check.yml");
  } else if (!targets.example.text.includes(`fa233333/backlink-guard@v${version}`)) {
    problems.push("examples/pr-check.yml");
  }

  if (targets.handoff.missing || countMatches(targets.handoff.text, handoffTag) !== 1) {
    problems.push("docs/handoff.md");
  } else if (!targets.handoff.text.includes(`Current tag is v${version}`)) {
    problems.push("docs/handoff.md");
  }

  if (expectedTag !== undefined) {
    if (!TAG.test(expectedTag) || expectedTag !== `v${version}`) problems.push(`tag ${expectedTag}`);
  }

  return { version, problems: [...new Set(problems)] };
}

function replaceOnce(text, pattern, replacement) {
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) return null;
  return text.replace(pattern, replacement);
}

function replaceLockfile(text, nextVersion) {
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof lock.version !== "string" || typeof lock.packages?.[""]?.version !== "string") return null;
  const top = replaceOnce(text, /^(\{\r?\n  "name": "backlink-guard",\r?\n  "version": ")[^"]+(")/g, "$1" + nextVersion + "$2");
  if (top === null) return null;
  return replaceOnce(
    top,
    /("packages": \{\r?\n    "": \{\r?\n      "name": "backlink-guard",\r?\n      "version": ")[^"]+(")/g,
    `$1${nextVersion}$2`,
  );
}

function sync(root, nextVersion) {
  if (!VERSION.test(nextVersion)) {
    console.error("version must use the x.y.z format");
    process.exit(1);
  }
  const targets = collectTargets(root);
  const missing = Object.values(targets).filter((item) => item.missing).map((item) => item.file);
  if (missing.length > 0) {
    console.error(missing.join("\n"));
    process.exit(1);
  }

  const nextPackage = replaceOnce(targets.packageJson.text, /("version": ")[^"]+(")/g, `$1${nextVersion}$2`);
  const nextLock = replaceLockfile(targets.lockfile.text, nextVersion);
  const nextReadmeNpx = replaceOnce(targets.readme.text, /github:fa233333\/backlink-guard#v\d+\.\d+\.\d+/g, `github:fa233333/backlink-guard#v${nextVersion}`);
  const nextReadme = nextReadmeNpx === null
    ? null
    : replaceOnce(nextReadmeNpx, /fa233333\/backlink-guard@v\d+\.\d+\.\d+/g, `fa233333/backlink-guard@v${nextVersion}`);
  const nextExample = replaceOnce(targets.example.text, /fa233333\/backlink-guard@v\d+\.\d+\.\d+/g, `fa233333/backlink-guard@v${nextVersion}`);
  const nextHandoff = replaceOnce(targets.handoff.text, /Current tag is v\d+\.\d+\.\d+/g, `Current tag is v${nextVersion}`);
  if (nextPackage === null || nextLock === null || nextReadme === null || nextExample === null || nextHandoff === null) {
    const problems = [];
    if (nextPackage === null) problems.push("package.json");
    if (nextLock === null) problems.push("package-lock.json");
    if (nextReadme === null) problems.push("README.md");
    if (nextExample === null) problems.push("examples/pr-check.yml");
    if (nextHandoff === null) problems.push("docs/handoff.md");
    console.error(problems.join("\n"));
    process.exit(1);
  }

  fs.writeFileSync(path.join(root, "package.json"), nextPackage);
  fs.writeFileSync(path.join(root, "package-lock.json"), nextLock);
  fs.writeFileSync(path.join(root, "README.md"), nextReadme);
  fs.writeFileSync(path.join(root, "examples/pr-check.yml"), nextExample);
  fs.writeFileSync(path.join(root, "docs/handoff.md"), nextHandoff);
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (parsed.command === "check") {
    const result = inspect(parsed.root, parsed.tag);
    if (result.problems.length > 0) {
      console.error(result.problems.join("\n"));
      process.exit(1);
    }
    return;
  }
  if (parsed.command === "sync") {
    if (!parsed.version) {
      console.error("version:sync requires x.y.z");
      process.exit(1);
    }
    sync(parsed.root, parsed.version);
    return;
  }
  console.error("Usage: node scripts/version.mjs check|sync");
  process.exit(1);
}

main();
