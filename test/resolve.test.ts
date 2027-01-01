import { describe, expect, it } from "vitest";
import type { PageRecord, SiteIndex } from "../src/html-index.js";
import { resolveReference } from "../src/resolve.js";

const site = new URL("https://docs.example.org/widget/");
const page: PageRecord = {
  file: "new page/index.html",
  anchors: new Set(["intro"]),
  title: "New page",
  redirectTo: null,
};
const index: SiteIndex = { root: "/", pages: new Map([["/new page/", [page]]]) };

function resolve(rule: string, from = "/old/") {
  return resolveReference("https://docs.example.org/widget/old/#legacy", site, index, {
    rules: new Map([[from, rule]]),
    file: null,
  });
}

describe("redirect path and fragment handling", () => {
  it.each(["/bad%ZZ", "https://docs.example.org/widget/bad%ZZ", "/new%20page/#%FF"])(
    "reports malformed encoding in %s without aborting the check",
    (rule) => {
      expect(resolve(rule)).toMatchObject({
        state: "unknown",
        reason: "Redirect target contains illegal URL encoding",
        redirected: true,
      });
    },
  );

  it("decodes a site-relative path without the configured prefix", () => {
    expect(resolve("/new%20page/#intro")).toMatchObject({ state: "valid", finalUrl: "/new page/" });
  });

  it("inherits the original fragment only when the redirect omits the fragment", () => {
    expect(resolve("/widget/new%20page/").state).toBe("missing-anchor");
    expect(resolve("/widget/new%20page/#").state).toBe("valid");
  });

  it("matches a prefixed redirect key without a trailing slash", () => {
    expect(resolve("/widget/new%20page/#intro", "/widget/old").state).toBe("valid");
  });

  it.each(["/widget/", "/widget"])("resolves an HTML redirect relative to the encoded page under %s", (root) => {
    const pages = new Map(index.pages);
    pages.set("/C#/old.html", [{ ...page, file: "C#/old.html", redirectTo: "../new%20page/#intro" }]);
    const result = resolveReference(
      "https://docs.example.org/widget/C%23/old.html",
      new URL(root, site),
      { ...index, pages },
      { rules: new Map(), file: null },
    );
    expect(result).toMatchObject({ state: "valid", finalUrl: "/new page/" });
  });
});
