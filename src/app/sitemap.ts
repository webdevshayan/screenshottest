import type { MetadataRoute } from "next";
import { getMetadataOrigin } from "@/lib/env";

// sitemap.xml (T29): the two PUBLIC marketing pages only. Session-gated app
// pages (/dashboard, /m/) and share pages (/d/, noindex by design) are never
// listed. Built statically — no DB reads (both pages are SSG).
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = getMetadataOrigin();
  return [
    { url: `${origin}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${origin}/pricing`, changeFrequency: "monthly", priority: 0.8 },
  ];
}
