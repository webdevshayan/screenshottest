import type { MetadataRoute } from "next";
import { getMetadataOrigin } from "@/lib/env";

// robots.txt (T29): the private surfaces stay out of crawlers. Share pages
// (/d/) additionally carry noindex metadata (T27) — the robots disallow and
// the meta tag are two independent layers (SEC-03 posture). /api/ exposes
// nothing to crawlers; /dashboard and /m/ are session-gated app pages.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/d/", "/dashboard", "/m/", "/api/"],
      },
    ],
    sitemap: `${getMetadataOrigin()}/sitemap.xml`,
  };
}
