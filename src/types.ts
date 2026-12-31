export type SourceKind = "markdown" | "jsonl" | "issue" | "pull" | "comment" | "tutorial";

export interface Reference {
  sourceId: string;
  sourceUrl: string;
  file: string;
  line: number;
  column: number;
  target: string;
  kind: SourceKind;
}

export type PageState = "valid" | "missing-page" | "missing-anchor" | "unknown";

export interface Resolution {
  state: PageState;
  reason: string;
  hops: string[];
  finalUrl: string | null;
  redirected: boolean;
}

export type Verdict = "new-failure" | "historical" | "fixed" | "compatible" | "unknown";

export type FailOnName = "new" | "new-unknown" | "unknown" | "empty";

export interface CheckPolicy {
  failOn: FailOnName[];
  maxUnknownRatio: number | null;
}

export interface Finding {
  target: string;
  verdict: Verdict;
  base: Resolution;
  head: Resolution;
  references: Array<{
    sourceId: string;
    sourceUrl: string;
    file: string;
    line: number;
    column: number;
  }>;
  suggestion: string | null;
}

export interface CoverageSource {
  id: string;
  type: string;
  location: string;
  references: number;
  skipped: number;
  checked: number;
  outOfScope: number;
  duplicates: number;
}

export interface CoverageScope {
  site: string;
  configuredSources: number;
  activeSources: number;
  baseFiles: number;
  headFiles: number;
  extracted: number;
  checked: number;
  outOfScope: number;
  duplicates: number;
  unknownRatio: number | null;
  validToUnknown: number;
  brokenToUnknown: number;
  baseUnknown: number;
}

export interface Coverage {
  sources: CoverageSource[];
  scope: CoverageScope;
  snapshot: string;
  truncated: boolean;
  failures: string[];
}

export interface ReportPolicy {
  failOn: FailOnName[];
  maxUnknownRatio: number | null;
  failures: string[];
}

export interface Report {
  schemaVersion: 1;
  generatedAt: string;
  coverage: Coverage;
  summary: {
    references: number;
    uniqueTargets: number;
    sources: number;
    newFailures: number;
    newFailureTargets: number;
    historical: number;
    fixed: number;
    compatible: number;
    unknown: number;
    empty: boolean;
    message: string | null;
  };
  findings: Finding[];
  warnings: string[];
  policy: ReportPolicy;
}

export class GuardError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = "GuardError";
  }
}
