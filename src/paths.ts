import fs from "node:fs";
import path from "node:path";
import { GuardError } from "./types.js";

export function reportUrl(url: URL | string): string {
  const clean = new URL(url);
  clean.username = "";
  clean.password = "";
  clean.search = "";
  return clean.href;
}

export function resolveFrom(baseDir: string, maybeRelative: string): string {
  return path.resolve(baseDir, maybeRelative);
}

export function assertInside(root: string, candidate: string, label: string): string {
  const rootReal = fs.realpathSync(root);
  let candidateReal: string;
  try {
    candidateReal = fs.realpathSync(candidate);
  } catch {
    const resolved = path.resolve(candidate);
    const rootResolved = path.resolve(root);
    if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
      throw new GuardError(`${label} escapes its root`);
    }
    return resolved;
  }
  if (candidateReal !== rootReal && !candidateReal.startsWith(rootReal + path.sep)) {
    throw new GuardError(`${label} escapes its root`);
  }
  return candidateReal;
}

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new GuardError(`Illegal encoding in ${value}`);
  }
}

export function fragmentFor(url: URL): { anchor: string; textDirective: boolean } {
  const raw = url.hash.slice(1);
  const delimiter = raw.indexOf(":~:");
  // Split before decoding so an encoded delimiter can still belong to an element id.
  return {
    anchor: safeDecode(delimiter === -1 ? raw : raw.slice(0, delimiter)),
    textDirective: delimiter !== -1 && /(?:^|&)text=/.test(raw.slice(delimiter + 3)),
  };
}

export function normalizeSitePath(sitePathname: string, urlPathname: string): string | null {
  const site = safeDecode(sitePathname);
  const target = safeDecode(urlPathname);
  const prefix = site.endsWith("/") ? site : `${site}/`;
  if (target === site || target === prefix.slice(0, -1)) return "/";
  if (!target.startsWith(prefix)) return null;
  const rest = target.slice(prefix.length);
  if (rest.split("/").includes("..")) return null;
  return `/${rest}`;
}

export function isInsideSite(siteUrl: URL, candidate: URL): boolean {
  if (candidate.protocol !== "http:" && candidate.protocol !== "https:") return false;
  if (candidate.origin !== siteUrl.origin) return false;
  try {
    return normalizeSitePath(siteUrl.pathname, candidate.pathname) !== null;
  } catch (error) {
    if (!(error instanceof GuardError)) throw error;
    // A broken suffix still counts as unknown if the site prefix itself is valid.
    const root = safeDecode(siteUrl.pathname).replace(/\/$/, "");
    if (!root) return true;
    const parts = candidate.pathname.replace(/%2f/gi, "/").split("/", root.split("/").length);
    try {
      return decodeURIComponent(parts.join("/")) === root;
    } catch {
      return false;
    }
  }
}

export function pageUrl(siteUrl: URL, sitePath: string): URL {
  // The index stores decoded paths. Keep literal #, ? and % inside their path segments.
  const base = new URL(siteUrl.origin);
  base.pathname = siteUrl.pathname.replace(/\/$/, "") + sitePath.split("/").map(encodeURIComponent).join("/");
  return base;
}
