import fs from "node:fs";
import type { Reference } from "./types.js";
import { GuardError } from "./types.js";
import { extractMarkdown } from "./markdown.js";
import { jsonlRows } from "./jsonl-rows.js";

export function readJsonl(file: string, sourceId: string): { references: Reference[]; skipped: number } {
  if (!fs.existsSync(file)) throw new GuardError(`JSONL source ${sourceId} is missing: ${file}`);
  if (!fs.statSync(file).isFile()) throw new GuardError(`JSONL source ${sourceId} is not a file: ${file}`);
  const references: Reference[] = [];
  let skipped = 0;
  for (const row of jsonlRows(file)) {
    const extracted = extractMarkdown(row.body, {
      sourceId: `${sourceId}:${row.id}`,
      sourceUrl: row.url,
      file: row.id,
      kind: row.kind,
    });
    if (extracted.length === 0) skipped += 1;
    for (const reference of extracted) references.push(reference);
  }
  return { references, skipped };
}
