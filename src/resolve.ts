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

function staysInside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
}

export function loadRedirects(buildRoot: string, configuredName: string | null): RedirectMap {
  const name = configuredName ?? "redirects.json";
  const file = path.resolve(buildRoot, name);
  if (!staysInside(buildRoot, file)) {
    throw new GuardError(`Redirect file escapes the build directory: ${name}`);
  }
  if (!fs.existsSync(file)) return { rules: new Map(), file: null };
  let realFile: string;
  try {
    realFile = fs.realpathSync(file);
  } catch (error) {
    throw new GuardError(`Cannot read redirects ${name}: ${(error as Error).message}`);
  }
  const realRoot = fs.realpathSync(buildRoot);
  if (!staysInside(realRoot, realFile)) {
    throw new GuardError(`Redirect file escapes the build directory: ${name}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(realFile, "utf8"));
  } catch {
    throw new GuardError(`Cannot read redirects ${name}: invalid JSON`);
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

function hasParentSegment(rule: string): boolean {
  const pathPart = rule.split(/[?#]/, 1)[0] ?? rule;
  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    // Illegal encoding is reported when the redirect URL is parsed.
  }
  return decoded.split(/[/\\]/).includes("..");
}

function siteRelativeRedirect(siteUrl: URL, rawPath: string, allowUnprefixed: boolean): string | null {
  const pathName = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const inside = normalizeSitePath(siteUrl.pathname, pathName);
  if (inside !== null) return inside;
  // A leading-slash target that omits the site prefix is site-relative.
  // Do not apply that reading after `..` has already climbed out of the prefix:
  // the URL parser removes the climb before this pathname is checked.
  return allowUnprefixed ? normalizeSitePath("/", pathName) : null;
}

function redirectRule(rules: Map<string, string>, sitePath: string, siteUrl: URL): string | undefined {
  const slashless = sitePath.endsWith("/") && sitePath !== "/" ? sitePath.slice(0, -1) : sitePath;
  const slashed = sitePath.endsWith("/") ? sitePath : `${sitePath}/`;
  const prefix = siteUrl.pathname.endsWith("/") ? siteUrl.pathname.slice(0, -1) : siteUrl.pathname;
  const match = (base: string) => rules.get(base + sitePath)
    ?? rules.get(base + slashed)
    ?? rules.get(base + slashless);
  return match("") ?? (prefix ? match(prefix) : undefined);
}

function pageUrl(siteUrl: URL, sitePath: string): URL {
  // The index stores decoded paths. Keep literal #, ? and % inside their path segments.
  const base = new URL(siteUrl.origin);
  base.pathname = siteUrl.pathname.replace(/\/$/, "") + sitePath.split("/").map(encodeURIComponent).join("/");
  return base;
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
      else nextUrl = new URL(rule, pageUrl(siteUrl, fromPage ? sitePath : "/"));
    } catch {
      return { state: "unknown", reason: "Redirect target is not a valid URL", hops, finalUrl: null, redirected };
    }
    if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
      hops.push(rule);
      return { state: "unknown", reason: "Redirect target is not a valid URL", hops, finalUrl: rule, redirected };
    }
    if (nextUrl.origin !== siteUrl.origin) {
      hops.push(rule);
      return {
        state: "unknown",
        reason: "Cross-site redirect is not verified",
        hops,
        finalUrl: rule,
        redirected,
      };
    }
    const absoluteRule = /^https?:\/\//i.test(rule) || rule.startsWith("//") || rule.startsWith("\\\\");
    let nextPath: string | null;
    try {
      nextPath = siteRelativeRedirect(siteUrl, nextUrl.pathname, !absoluteRule && !hasParentSegment(rule));
      // URL.hash is empty for both an omitted fragment and an explicit trailing "#".
      if (nextPath && nextUrl.href.includes("#")) fragment = safeDecode(nextUrl.hash.slice(1));
    } catch (error) {
      if (!(error instanceof GuardError)) throw error;
      return { state: "unknown", reason: error.message, hops: [...hops, rule], finalUrl: rule, redirected };
    }
    if (!nextPath) {
      if (absoluteRule) hops.push(rule);
      return {
        state: "unknown",
        reason: "Redirect leaves the site root",
        hops,
        finalUrl: rule,
        redirected,
      };
    }
    sitePath = nextPath;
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
