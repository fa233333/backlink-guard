import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { GuardError, type SourceKind } from "./types.js";

const KINDS = new Set(["issue", "pull", "comment", "tutorial", "jsonl"]);

// Retain line endings so the collector knows when an append needs a separator.
function* lines(file: string) {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const decoder = new StringDecoder("utf8");
  const fd = fs.openSync(file, "r");
  try {
    let pending = "";
    for (;;) {
      const count = fs.readSync(fd, buffer);
      if (!count) break;
      const chunk = decoder.write(buffer.subarray(0, count));
      let start = 0;
      for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
        yield pending + chunk.slice(start, end + 1);
        pending = "";
        start = end + 1;
      }
      pending += chunk.slice(start);
    }
    pending += decoder.end();
    if (pending) yield pending;
  } finally {
    fs.closeSync(fd);
  }
}

export function* jsonlRows(file: string) {
  let lineNumber = 0;
  for (const line of lines(file)) {
    lineNumber++;
    if (!line.trim()) continue;
    const location = `${file}:${lineNumber}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new GuardError(`${location}: invalid JSON`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new GuardError(`${location}: expected an object`);
    }
    const { id, url, kind, body } = parsed as Record<string, unknown>;
    if (typeof id !== "string" || typeof url !== "string" || typeof body !== "string" || typeof kind !== "string") {
      throw new GuardError(`${location}: id, url, kind, and body are required`);
    }
    if (!KINDS.has(kind)) throw new GuardError(`${location}: unsupported kind`);
    yield { id, url, kind: kind as SourceKind, body, terminated: line.endsWith("\n") };
  }
}
