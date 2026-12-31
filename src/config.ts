import fs from "node:fs";
import path from "node:path";
import { GuardError } from "./types.js";
import { resolveFrom } from "./paths.js";

export interface MarkdownSource {
  type: "markdown";
  id: string;
  root: string;
}

export interface JsonlSource {
  type: "jsonl";
  id: string;
  file: string;
}

export type SourceConfig = MarkdownSource | JsonlSource;

export interface CheckConfig {
  site: string;
  siteUrl: URL;
  sources: SourceConfig[];
  redirects: string | null;
  configDir: string;
}

export function loadConfig(configPath: string): CheckConfig {
  const absolute = path.resolve(configPath);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(absolute, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new GuardError(`Cannot read config ${configPath}: invalid JSON`);
    }
    throw new GuardError(`Cannot read config ${configPath}: ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== "object") throw new GuardError("Config must be a JSON object");
  const config = raw as Record<string, unknown>;
  if (typeof config.site !== "string") throw new GuardError("Config site must be a string");
  let siteUrl: URL;
  try {
    siteUrl = new URL(config.site);
  } catch {
    throw new GuardError("Config site must be an absolute URL");
  }
  if (siteUrl.protocol !== "http:" && siteUrl.protocol !== "https:") {
    throw new GuardError("Config site must use http or https");
  }
  if (siteUrl.username || siteUrl.password) {
    throw new GuardError("Config site must not include credentials");
  }
  try {
    decodeURIComponent(siteUrl.pathname);
  } catch {
    throw new GuardError("Config site path has invalid percent encoding");
  }
  if (!Array.isArray(config.sources) || config.sources.length === 0) {
    throw new GuardError("Config sources must be a non-empty array");
  }
  const configDir = path.dirname(absolute);
  const seenIds = new Set<string>();
  const sources: SourceConfig[] = config.sources.map((item, index) => {
    if (!item || typeof item !== "object") throw new GuardError(`Source ${index} must be an object`);
    const source = item as Record<string, unknown>;
    if (typeof source.id !== "string" || !source.id) throw new GuardError(`Source ${index} needs an id`);
    if (seenIds.has(source.id)) throw new GuardError(`Duplicate source id ${source.id}`);
    seenIds.add(source.id);
    if (source.type === "markdown") {
      if (typeof source.root !== "string") throw new GuardError(`Source ${source.id} needs root`);
      return { type: "markdown", id: source.id, root: resolveFrom(configDir, source.root) };
    }
    if (source.type === "jsonl") {
      if (typeof source.file !== "string") throw new GuardError(`Source ${source.id} needs file`);
      return { type: "jsonl", id: source.id, file: resolveFrom(configDir, source.file) };
    }
    throw new GuardError(`Source ${source.id} has unsupported type`);
  });
  if (config.redirects !== undefined && typeof config.redirects !== "string") {
    throw new GuardError("Config redirects must be a string");
  }
  const redirects = typeof config.redirects === "string" ? config.redirects : null;
  if (redirects !== null && !redirects.trim()) {
    throw new GuardError("Config redirects must be a non-empty relative path");
  }
  return { site: config.site, siteUrl, sources, redirects, configDir };
}
