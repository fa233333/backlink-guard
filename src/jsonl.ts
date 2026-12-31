import fs from "node:fs";
import type { Reference, SourceKind } from "./types.js";
import { GuardError } from "./types.js";
import { extractMarkdown } from "./markdown.js";

const KINDS = new Set(["issue", "pull", "comment", "tutorial", "jsonl"]);

export function readJsonl(file: string, sourceId: string): { references: Reference[]; skipped: number } {
  if (!fs.existsSync(file)) throw new GuardError(`JSONL source ${sourceId} is missing: ${file}`);
  if (!fs.statSync(file).isFile()) throw new GuardError(`JSONL source ${sourceId} is not a file: ${file}`);
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const references: Reference[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new GuardError(`${file}:${index + 1}: invalid JSON`);
    }
    if (!parsed || typeof parsed !== "object") throw new GuardError(`${file}:${index + 1}: expected an object`);
    const row = parsed as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.url !== "string" || typeof row.body !== "string" || typeof row.kind !== "string") {
      throw new GuardError(`${file}:${index + 1}: id, url, kind, and body are required`);
    }
    if (!KINDS.has(row.kind)) throw new GuardError(`${file}:${index + 1}: unsupported kind ${row.kind}`);
    const extracted = extractMarkdown(row.body, {
      sourceId: `${sourceId}:${row.id}`,
      sourceUrl: row.url,
      file: row.id,
      kind: row.kind as SourceKind,
    });
    if (extracted.length === 0) skipped += 1;
    for (const reference of extracted) references.push(reference);
  });
  return { references, skipped };
}
