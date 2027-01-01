import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";

// T29: the private surfaces must stay out of crawlers. robots.txt disallows
// share pages (/d/ — additionally noindex via T27 metadata), the session-gated
// app pages (/dashboard, /m/), and /api/. Sitemap lists ONLY the two public
// marketing pages (absolute URLs — MetadataRoute contract).

describe("robots.txt contract", () => {
  const rules = robots().rules;
  // single rule group for the "*" agent (arrays allowed by the type)
  const groups = Array.isArray(rules) ? rules : [rules];
  const star = groups.find((g) => g.userAgent === "*" || (Array.isArray(g.userAgent) && g.userAgent.includes("*")));

  it("has a catch-all agent rule", () => {
    expect(star).toBeDefined();
  });

  it("disallows share pages, app pages, and the API", () => {
    const disallow = Array.isArray(star?.disallow) ? star!.disallow : [star!.disallow];
    for (const path of ["/d/", "/dashboard", "/m/", "/api/"]) {
      expect(disallow, `missing disallow ${path}`).toContain(path);
    }
  });

  it("allows the public marketing pages", () => {
    expect(star?.allow).toBe("/");
  });

  it("points at the sitemap", () => {
    const raw = robots().sitemap;
    const urls = (Array.isArray(raw) ? raw : [raw]).filter(
      (u): u is string => typeof u === "string",
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.endsWith("/sitemap.xml")).toBe(true);
    }
  });
});

describe("sitemap.xml contract", () => {
  it("lists exactly the two public marketing pages as absolute URLs", () => {
    const entries = sitemap();
    expect(entries).toHaveLength(2);
    const paths = entries.map((e) => new URL(e.url).pathname);
    expect(paths).toContain("/");
    expect(paths).toContain("/pricing");
  });

  it("never lists private or session-gated surfaces", () => {
    for (const entry of sitemap()) {
      expect(entry.url).not.toMatch(/\/d\//);
      expect(entry.url).not.toMatch(/\/dashboard/);
      expect(entry.url).not.toMatch(/\/m\//);
      expect(entry.url).not.toMatch(/\/api\//);
    }
  });
});
