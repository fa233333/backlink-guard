import { expect, it, vi } from "vitest";
import { runCheck } from "../src/check.js";
import * as markdown from "../src/markdown.js";

it("collects a large JSONL batch before deduplicating identical locations", () => {
  // Isolate aggregation from parser cost. Spreading this many items into push()
  // would exceed the maximum number of arguments on supported Node versions.
  const count = 150_000;
  const extract = vi.spyOn(markdown, "extractMarkdown").mockImplementationOnce((_, meta) => {
    return Array(count).fill({ ...meta, target: "https://docs.example.org/widget/setup/#linux", line: 1, column: 5 });
  });
  try {
    const report = runCheck({
      configPath: "examples/demo/config.json",
      baseDir: "examples/demo/base",
      headDir: "examples/demo/head",
    });
    expect(report.coverage.sources.find((source) => source.type === "jsonl")).toMatchObject({
      references: count, checked: 1, duplicates: count - 1, outOfScope: 0,
    });
    expect(report.coverage.scope.duplicates).toBe(count - 1);
    const setup = report.findings.find((finding) => finding.target.endsWith("/setup/#linux"));
    expect(setup?.references).toHaveLength(1);
    expect(setup?.verdict).toBe("new-failure");
  } finally {
    extract.mockRestore();
  }
});
