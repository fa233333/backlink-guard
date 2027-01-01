import fs from "node:fs";
import path from "node:path";
import { GuardError } from "./types.js";

export const REPORT_TITLE = "# BacklinkGuard report";

// Read only the summary prefix, even if the last run wrote a very large report.
export function isMarkdownReport(file: string): boolean {
  const buffer = Buffer.alloc(160);
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.readSync(fd, buffer);
    const [title, blank, count, gap, targets] = buffer.toString("utf8", 0, size).split(/\r?\n/);
    return title === REPORT_TITLE && blank === "" && gap === ""
      && (count === "未收录引用" || /^References: \d+$/.test(count ?? ""))
      && /^- Unique targets: \d+$/.test(targets ?? "");
  } finally {
    fs.closeSync(fd);
  }
}

export function reportPaths(outDir: string) {
  const jsonPath = path.join(outDir, "report.json");
  const markdownPath = path.join(outDir, "report.md");
  // Check both files before writing either one. Following an output link
  // could overwrite an unrelated input, including one outside the source tree.
  for (const file of [jsonPath, markdownPath]) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink > 1)) {
      throw new GuardError(`Cannot write ${file}: expected a regular file without links`);
    }
  }
  return { jsonPath, markdownPath };
}

export function existingReports(outDir?: string): Set<string> {
  const files = new Set<string>();
  if (outDir) {
    for (const file of Object.values(reportPaths(outDir))) {
      if (fs.existsSync(file)) files.add(fs.realpathSync(file));
    }
  }
  return files;
}

export function assertSeparateInput(reports: ReadonlySet<string>, input: string | null) {
  if (!input || !reports.size || !fs.existsSync(input)) return;
  const file = fs.realpathSync(input);
  if (reports.has(file)) throw new GuardError(`Cannot write ${file}: it is also a check input`);
}
