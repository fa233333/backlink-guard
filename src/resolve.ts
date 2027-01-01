import fs from "node:fs";
import path from "node:path";
import type { Resolution } from "./types.js";
import { GuardError } from "./types.js";
import { fragmentFor, isInsideSite, normalizeSitePath, pageUrl, reportUrl, safeDecode } from "./paths.js";

import { lookupPage, type SiteIndex } from "./html-index.js";

const CONFLICT = Symbol("conflicting redirect targets");
type RedirectRule = string | typeof CONFLICT;

export interface RedirectMap {
  rules: Map<string, RedirectRule>;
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
  const rules = new Map<string, RedirectRule>();
  for (const [from, to] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof to !== "string") throw new GuardError(`Redirect target for ${from} must be a string`);
    const key = normalizeRedirectKey(from);
    const previous = rules.get(key);
    rules.set(key, previous === undefined || previous === to ? to : CONFLICT);
  }
  return { rules, file };
}

function normalizeRedirectKey(value: string): string {
  // Match the decoded routes in the HTML index, including literal percent signs.
  let route = value;
  try {
    route = decodeURIComponent(value);
  } catch {
    // Generators can also emit file names like "100%" without URL encoding.
  }
  return "/" + route.replace(/^\/+/, "");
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

function redirectRule(rules: Map<string, RedirectRule>, sitePath: string, siteUrl: URL): RedirectRule | undefined {
  const slashless = sitePath.replace(/\/$/, "");
  const slashed = sitePath.endsWith("/") ? sitePath : `${sitePath}/`;
  const prefix = safeDecode(siteUrl.pathname).replace(/\/$/, "");
  const match = (base: string) => rules.get(base + sitePath)
    ?? rules.get(base + slashed)
    ?? rules.get(base + slashless);
  return match("") ?? (prefix ? match(prefix) : undefined);
}

function unverifiedRedirect(reason: string, hops: string[], url: URL): Resolution {
  const finalUrl = reportUrl(url);
  return { state: "unknown", reason, hops: [...hops, finalUrl], finalUrl, redirected: true };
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
    return { state: "unknown", reason: (error as Error).message, hops: [reportUrl(url)], finalUrl: null, redirected: false };
  }
  let sitePath: string | null;
  let fragment: string;
  let textDirective: boolean;
  try {
    sitePath = normalizeSitePath(siteUrl.pathname, url.pathname);
    const parsed = fragmentFor(url);
    fragment = parsed.anchor;
    textDirective = parsed.textDirective;
  } catch (error) {
    return { state: "unknown", reason: (error as Error).message, hops: [reportUrl(url)], finalUrl: null, redirected: false };
  }
  if (sitePath === null) {
    return { state: "unknown", reason: "Path is outside the site root", hops: [reportUrl(url)], finalUrl: null, redirected: false };
  }

  const hops = [sitePath + (fragment ? `#${fragment}` : "")];
  const seen = new Set<string>([sitePath]);
  let redirected = false;
  for (let hop = 0; hop < 8; hop += 1) {
    const configured = redirectRule(redirects.rules, sitePath, siteUrl);
    if (configured === CONFLICT) {
      return { state: "unknown", reason: "Conflicting redirect targets", hops, finalUrl: null, redirected };
    }
    const stub = configured ? null : lookupPage(index, sitePath).page;
    const rule = configured || stub?.redirectTo;
    if (!rule) break;
    redirected = true;
    let nextUrl: URL;
    try {
      let base = pageUrl(siteUrl, stub ? sitePath : "/");
      if (stub?.baseHref && URL.canParse(stub.baseHref, base)) {
        base = new URL(stub.baseHref, base);
      }
      nextUrl = new URL(rule, base);
    } catch {
      return { state: "unknown", reason: "Redirect target is not a valid URL", hops, finalUrl: null, redirected };
    }
    if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
      return { state: "unknown", reason: "Redirect target is not a valid URL", hops, finalUrl: null, redirected };
    }
    if (nextUrl.origin !== siteUrl.origin) {
      return unverifiedRedirect("Cross-site redirect is not verified", hops, nextUrl);
    }
    const localPath = /^\/(?![/\\])/.test(rule.trim());
    let nextPath: string | null;
    try {
      nextPath = siteRelativeRedirect(siteUrl, nextUrl.pathname, localPath && !hasParentSegment(rule));
      // URL.hash is empty for both an omitted fragment and an explicit trailing "#".
      if (nextPath && nextUrl.href.includes("#")) {
        const parsed = fragmentFor(nextUrl);
        fragment = parsed.anchor;
        textDirective = parsed.textDirective;
      }
    } catch (error) {
      if (!(error instanceof GuardError)) throw error;
      return { state: "unknown", reason: "Redirect target contains illegal URL encoding", hops, finalUrl: null, redirected };
    }
    if (!nextPath) {
      return unverifiedRedirect("Redirect leaves the site root", hops, nextUrl);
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
  const anchorExists = !fragment || fragment.toLowerCase() === "top" || found.page.anchors.has(fragment);
  if (textDirective && (!fragment || !anchorExists)) {
    return { state: "unknown", reason: "Text fragment matching is not verified offline", hops, finalUrl: sitePath, redirected };
  }
  if (!anchorExists) {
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
