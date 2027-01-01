import { getAllowlistHosts } from "./env";

// SSRF guard — STUB for T08 (BUILD_PLAN T08: "ssrf.validateTarget() called
// before create/update (T13 interface stubbed here, real in T13)").
//
// This stub implements the gates that need no DNS work: the scheme gate
// (never bypassable, not even by the allowlist), hostname-literal blocks,
// and IP-literal private-range checks. The full implementation (CIDR
// blocklist incl. IPv6/mapped forms, injectable resolver, redirect-chain
// validator, webhook gate) replaces this body in T13 — interface stable.

export interface ValidateTargetOptions {
  /** Exact-host allowlist (SCREENSHOT_ALLOWLIST_HOSTS) — bypasses the
   * blocklist for listed hosts only; never bypasses the scheme gate. */
  allowlistHosts?: string[];
}

export type ValidateTargetResult =
  | { ok: true }
  | { ok: false; reason: string };

/** IPv4 private/reserved ranges enforced by the stub (T13 adds full CIDR machinery). */
const PRIVATE_V4_PATTERNS: ReadonlyArray<{ prefix: number; re: RegExp }> = [
  { prefix: 0, re: /^0\./ }, // 0.0.0.0/8
  { prefix: 10, re: /^10\./ }, // 10/8
  { prefix: 100, re: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./ }, // 100.64/10
  { prefix: 127, re: /^127\./ }, // loopback
  { prefix: 169, re: /^169\.254\./ }, // link-local / cloud metadata
  { prefix: 172, re: /^172\.(1[6-9]|2\d|3[01])\./ }, // 172.16/12
  { prefix: 192, re: /^192\.168\./ }, // 192.168/16
  { prefix: 198, re: /^198\.(1[89])\./ }, // 198.18/15 benchmark
  { prefix: 224, re: /^22[3-9]\./ }, // 224/4
  { prefix: 240, re: /^24[0-9]\./ }, // 240/4
];

function isPrivateV4Literal(host: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return false;
  }
  return PRIVATE_V4_PATTERNS.some(({ re }) => re.test(host));
}

function isPrivateV6Literal(rawHost: string): boolean {
  // strip brackets; bracketed form is rejected by the URL host regex at the
  // schema layer, but the SSRF gate stays defensive for direct callers
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) {
    return false;
  }
  if (host === "::" || host === "::1") return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true; // fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true; // fe80::/10
  if (/^ff[0-9a-f]{2}:/.test(host)) return true; // ff00::/8
  if (/^64:ff9b:/.test(host)) return true; // NAT64
  if (/^::ffff:\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true; // IPv4-mapped → normalized and re-checked in T13
  return false;
}

/**
 * Validate a user-supplied monitor target before create/update (and, in
 * T13+, before capture and webhook use). No DNS in this stub — literal-only
 * gates; "even before DNS check" is enforced at the zod layer too.
 */
export async function validateTarget(
  url: string,
  options: ValidateTargetOptions = {},
): Promise<ValidateTargetResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "target is not a valid absolute URL" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "target scheme must be http or https" };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const allowlist = (options.allowlistHosts ?? getAllowlistHosts()).map((h) =>
    h.toLowerCase().replace(/\.+$/, ""),
  );

  // literal name blocks — never allowlisted around the scheme gate
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.startsWith("metadata.")) {
    return { ok: false, reason: "target host is blocked (internal/metadata hostname)" };
  }

  if (allowlist.includes(host)) {
    return { ok: true }; // exact-host allowlist bypass; scheme already enforced
  }

  if (isPrivateV4Literal(host)) {
    return { ok: false, reason: "target resolves to a private/reserved address" };
  }
  if (isPrivateV6Literal(host)) {
    return { ok: false, reason: "target resolves to a private/reserved address" };
  }
  return { ok: true };
}
