import fs from "node:fs";
import path from "node:path";
import type { Resolution } from "./types.js";
import { GuardError } from "./types.js";
import { isInsideSite, normalizeSitePath, safeDecode } from "./paths.js";

import { lookupPage, type SiteIndex } from "./html-index.js";

export interface RedirectMap {
  rules: Map<string, string>;
  file: string | null;
}

function redirectFilePath(buildRoot: string, configuredName: string | null): string {
  const name = configuredName ?? "redirects.json";
  if (!name.trim()) throw new GuardError("redirects must be a non-empty relative path");
  if (path.isAbsolute(name)) throw new GuardError("redirects must be a relative path inside the build directory");
  const root = path.resolve(buildRoot);
  const file = path.resolve(root, name);
  if (file === root || !file.startsWith(root + path.sep)) {
    throw new GuardError("redirects path escapes the build directory");
  }
  return file;
}

export function loadRedirects(buildRoot: string, configuredName: string | null): RedirectMap {
  const file = redirectFilePath(buildRoot, configuredName);
  if (!fs.existsSync(file)) return { rules: new Map(), file: null };
  const real = fs.realpathSync(file);
  const rootReal = fs.realpathSync(buildRoot);
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new GuardError("redirects path escapes the build directory");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new GuardError(`Cannot read redirects ${file}: ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new GuardError("redirects.json must be an object");
  }
  const rules = new Map<string, string>();
  for (const [from, to] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof to !== "string") throw new GuardError(`Redirect target for ${from} must be a string`);
    rules.set(normalizeRedirectKey(from), to);
  }
  return { rules, file };
}

function normalizeRedirectKey(value: string): string {
  const trimmed = value.replace(/^\/+/, "");
  return `/${trimmed}`;
}

function siteRelativeRedirect(siteUrl: URL, rawPath: string): string | null {
  const pathName = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const inside = normalizeSitePath(siteUrl.pathname, pathName);
  if (inside !== null) return inside;
  if (pathName.split("/").includes("..")) return null;
  return pathName;
}

function redirectRule(rules: Map<string, string>, sitePath: string, siteUrl: URL): string | undefined {
  const slashless = sitePath.endsWith("/") && sitePath !== "/" ? sitePath.slice(0, -1) : sitePath;
  const slashed = sitePath.endsWith("/") ? sitePath : `${sitePath}/`;
  const prefix = siteUrl.pathname.endsWith("/") ? siteUrl.pathname.slice(0, -1) : siteUrl.pathname;
  return rules.get(sitePath)
    ?? rules.get(slashed)
    ?? rules.get(slashless)
    ?? (prefix && prefix !== "/" ? rules.get(`${prefix}${sitePath}`) ?? rules.get(`${prefix}${slashed}`) : undefined);
}

function pageUrl(siteUrl: URL, sitePath: string): URL {
  return new URL(sitePath.replace(/^\//, ""), siteUrl);
}

export function resolveReference(
  target: string,
  siteUrl: URL,
  index: SiteIndex,
  redirects: RedirectMap,
): Resolution {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return { state: "unknown", reason: "Reference is not an absolute URL", hops: [], finalUrl: null, redirected: false };
  }
  try {
    if (!isInsideSite(siteUrl, url)) {
      return { state: "unknown", reason: "Reference is outside the configured site", hops: [], finalUrl: null, redirected: false };
    }
  } catch (error) {
    return { state: "unknown", reason: (error as Error).message, hops: [target], finalUrl: null, redirected: false };
  }
  let sitePath: string | null;
  let fragment: string;
  try {
    sitePath = normalizeSitePath(siteUrl.pathname, url.pathname);
    fragment = url.hash ? safeDecode(url.hash.slice(1)) : "";
  } catch (error) {
    return { state: "unknown", reason: (error as Error).message, hops: [target], finalUrl: null, redirected: false };
  }
  if (sitePath === null) {
    return { state: "unknown", reason: "Path is outside the site root", hops: [target], finalUrl: null, redirected: false };
  }

  const hops = [sitePath + (fragment ? `#${fragment}` : "")];
  const seen = new Set<string>([sitePath]);
  let redirected = false;
  for (let hop = 0; hop < 8; hop += 1) {
    let rule = redirectRule(redirects.rules, sitePath, siteUrl);
    let fromPage = false;
    if (!rule) {
      const current = lookupPage(index, sitePath);
      if (current.page?.redirectTo) {
        rule = current.page.redirectTo;
        fromPage = true;
      }
    }
    if (!rule) break;
    redirected = true;
    let nextUrl: URL;
    try {
      if (/^https?:\/\//i.test(rule)) nextUrl = new URL(rule);
      else if (rule.startsWith("/")) nextUrl = new URL(rule, siteUrl.origin);
      else if (fromPage) nextUrl = new URL(rule, pageUrl(siteUrl, sitePath));
      else nextUrl = new URL(rule, siteUrl);
    } catch {
      return { state: "unknown", reason: "Redirect target is not a valid URL", hops, finalUrl: null, redirected };
    }
    if (/^https?:\/\//i.test(rule) && !isInsideSite(siteUrl, nextUrl)) {
      hops.push(rule);
      return {
        state: "unknown",
        reason: nextUrl.origin !== siteUrl.origin ? "Cross-site redirect is not verified" : "Redirect leaves the site root",
        hops,
        finalUrl: rule,
        redirected,
      };
    }
    const nextPath = siteRelativeRedirect(siteUrl, nextUrl.pathname);
    if (!nextPath) {
      return { state: "unknown", reason: "Redirect leaves the site root", hops, finalUrl: rule, redirected };
    }
    sitePath = nextPath;
    if (nextUrl.hash) fragment = safeDecode(nextUrl.hash.slice(1));
    hops.push(sitePath + (fragment ? `#${fragment}` : ""));
    if (seen.has(sitePath)) {
      return { state: "unknown", reason: "Redirect loop", hops, finalUrl: null, redirected };
    }
    seen.add(sitePath);
  }

  const pendingRule = redirectRule(redirects.rules, sitePath, siteUrl) ?? lookupPage(index, sitePath).page?.redirectTo;
  if (pendingRule) {
    return { state: "unknown", reason: "Redirect chain exceeds 8 hops", hops, finalUrl: null, redirected };
  }

  const found = lookupPage(index, sitePath);
  if (found.conflict) {
    return { state: "unknown", reason: "Multiple pages match this path", hops, finalUrl: null, redirected };
  }
  if (!found.page) {
    return { state: "missing-page", reason: "No HTML page matches this path", hops, finalUrl: null, redirected };
  }
  if (fragment && !found.page.anchors.has(fragment)) {
    return {
      state: "missing-anchor",
      reason: `Anchor #${fragment} is missing`,
      hops,
      finalUrl: sitePath,
      redirected,
    };
  }
  return { state: "valid", reason: redirected ? "Resolved after redirect" : "Page and anchor exist", hops, finalUrl: sitePath, redirected };
}
