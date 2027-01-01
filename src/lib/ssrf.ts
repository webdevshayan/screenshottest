import { lookup } from "node:dns/promises";
import { getAllowlistHosts } from "./env";

// SSRF guard (ARCHITECTURE §5.1, SECURITY SEC-01) — the ONLY path by which a
// user-influenced URL may be fetched: capture pre-flight (T15), the per-request
// Chromium gate (T15), the alert webhook (T22), and monitor create/update
// validation (T08). One implementation, several consumers.
//
// Layers, in order:
//   1. scheme gate — http/https only, NEVER bypassable by the allowlist;
//   2. hostname literal blocks (localhost, *.localhost, *.local, metadata.*)
//      — pre-DNS, also not allowlisted around;
//   3. exact-host allowlist escape (SCREENSHOT_ALLOWLIST_HOSTS, dev/test only)
//      — bypasses the blocklist for listed hosts only;
//   4. IP-literal CIDR blocklist — IPv4 ranges, IPv6 ranges, IPv4-mapped
//      normalization, decimal/octal/hex IPv4 encodings (WHATWG URL already
//      canonicalizes these before we see them — verified in T13);
//   5. DNS resolution via the injectable resolver — EVERY resolved address
//      must be public; resolution failure is fail-closed.
//
// DEV-10: setDefaultSsrfResolver() is a test-only seam so route-level
// integration tests (iteration-1 CRUD tests post hostname URLs) stay
// network-free; production always uses real DNS.

export interface ValidateTargetOptions {
  /** Exact-host allowlist (SCREENSHOT_ALLOWLIST_HOSTS) — bypasses the
   * blocklist for listed hosts only; never bypasses the scheme gate. */
  allowlistHosts?: string[];
  /** Injectable DNS resolver (unit tests); defaults to real dns.lookup. */
  resolve?: SsrfResolver;
}

export type ValidateTargetResult =
  | { ok: true }
  | { ok: false; reason: string };

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type SsrfResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

// ---------------------------------------------------------------------------
// CIDR blocklist (SEC-01 range list, ARCH §5.1)

const BLOCKED_V4_RANGES: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local / cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmark
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved (incl. 255.255.255.255 broadcast)
];

const BLOCKED_V6_RANGES: ReadonlyArray<readonly [string, number]> = [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7], // ULA
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
  ["64:ff9b::", 96], // NAT64 well-known prefix
  ["::ffff:0:0", 96], // IPv4-mapped (normalized then re-checked; blocked whole per ARCH §5.1)
];

function ipToBigInt(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let n = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const v = Number(part);
    if (v > 255) {
      return null;
    }
    n = (n << 8n) | BigInt(v);
  }
  return n;
}

/**
 * Parse an IPv6 address (with :: compression, embedded IPv4 tails, and
 * zone-id stripping) into its 128-bit value. Null for anything unparseable.
 */
function ipv6ToBigInt(input: string): bigint | null {
  let s = input.toLowerCase();
  const pct = s.indexOf("%");
  if (pct !== -1) {
    s = s.slice(0, pct); // strip zone id
  }
  if (s.length === 0 || !s.includes(":")) {
    return null;
  }
  // embedded IPv4 tail (e.g. 64:ff9b::10.0.0.1) → two hextets
  const lastColon = s.lastIndexOf(":");
  const tailPart = s.slice(lastColon + 1);
  let tailHextets: number[] = [];
  if (tailPart.includes(".")) {
    const v4 = ipToBigInt(tailPart);
    if (v4 === null) {
      return null;
    }
    tailHextets = [Number((v4 >> 16n) & 0xffffn), Number(v4 & 0xffffn)];
    s = s.slice(0, lastColon + 1);
  }
  const dbl = s.indexOf("::");
  let groups: string[];
  if (dbl !== -1) {
    if (s.indexOf("::", dbl + 2) !== -1) {
      return null; // more than one ::
    }
    const left = s.slice(0, dbl);
    const right = s.slice(dbl + 2);
    const leftGroups = left === "" ? [] : left.split(":");
    const rightGroups = right === "" ? [] : right.split(":");
    const zeros = 8 - leftGroups.length - rightGroups.length - tailHextets.length;
    if (zeros < 1) {
      return null;
    }
    groups = [
      ...leftGroups,
      ...Array.from({ length: zeros }, () => "0"),
      ...rightGroups,
    ];
  } else {
    groups = s.split(":");
  }
  if (groups.length !== 8) {
    return null;
  }
  let n = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return null;
    }
    n = (n << 16n) | BigInt(parseInt(group, 16));
  }
  return n;
}

function parseHextets(network: string): bigint {
  const value = ipv6ToBigInt(network);
  if (value === null) {
    throw new Error(`invalid blocklist network: ${network}`);
  }
  return value;
}

interface IpRange {
  lo: bigint;
  hi: bigint;
}

function buildRanges(
  networks: ReadonlyArray<readonly [string, number]>,
  bits: number,
): IpRange[] {
  return networks.map(([network, prefix]) => {
    const base =
      bits === 32
        ? (ipToBigInt(network) as bigint)
        : parseHextets(network);
    const hostBits = BigInt(bits - prefix);
    const lo = base & (~((1n << hostBits) - 1n));
    const hi = lo | ((1n << hostBits) - 1n);
    return { lo, hi };
  });
}

const V4_RANGES = buildRanges(BLOCKED_V4_RANGES, 32);
const V6_RANGES = buildRanges(BLOCKED_V6_RANGES, 128);

function inRanges(n: bigint, ranges: IpRange[]): boolean {
  return ranges.some((r) => n >= r.lo && n <= r.hi);
}

/** True when the IPv4 address is inside the SEC-01 blocklist. */
export function isBlockedIpv4(ip: string): boolean {
  const n = ipToBigInt(ip);
  return n !== null && inRanges(n, V4_RANGES);
}

/** True when the IPv6 address (or mapped form) is inside the blocklist. */
export function isBlockedIpv6(address: string): boolean {
  const n = ipv6ToBigInt(address.replace(/^\[|\]$/g, ""));
  if (n === null) {
    return true; // unparseable → fail-closed
  }
  if (inRanges(n, V6_RANGES)) {
    return true;
  }
  // IPv4-mapped form (::ffff:a.b.c.d): normalize then re-check as IPv4
  if ((n >> 32n) === 0xffffn) {
    const v4 = Array.from({ length: 4 }, (_, i) =>
      Number((n >> BigInt(24 - 8 * i)) & 0xffn),
    ).join(".");
    return isBlockedIpv4(v4);
  }
  return false;
}

function isIpLiteral(host: string): "ipv4" | "ipv6" | null {
  if (ipToBigInt(host) !== null) {
    return "ipv4";
  }
  if (host.includes(":")) {
    return "ipv6";
  }
  return null;
}

// ---------------------------------------------------------------------------
// hostname literal blocks (pre-DNS, pre-allowlist)

function isBlockedHostname(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.startsWith("metadata.")
  );
}

// ---------------------------------------------------------------------------
// resolver

const realResolver: SsrfResolver = async (hostname) => {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

let defaultResolver: SsrfResolver = realResolver;

/**
 * TEST-ONLY seam (DEV-10): swap the default DNS resolver so route-level
 * integration tests that post hostname URLs stay network-free. Pass null to
 * restore real DNS. Production code must never call this.
 */
export function setDefaultSsrfResolver(resolver: SsrfResolver | null): void {
  defaultResolver = resolver ?? realResolver;
}

/** The current default resolver (real DNS, or the test seam while installed). */
export function getDefaultSsrfResolver(): SsrfResolver {
  return defaultResolver;
}

function checkResolvedAddress(addr: ResolvedAddress): boolean {
  if (addr.family === 4) {
    return !isBlockedIpv4(addr.address);
  }
  if (addr.family === 6) {
    return !isBlockedIpv6(addr.address);
  }
  return false; // unknown family → fail-closed
}

/** Shared core: scheme + literal + allowlist + blocklist/DNS for one URL. */
async function checkUrl(
  parsed: URL,
  options: ValidateTargetOptions,
): Promise<ValidateTargetResult> {
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const allowlist = (options.allowlistHosts ?? getAllowlistHosts()).map((h) =>
    h.toLowerCase().replace(/\.+$/, ""),
  );

  // literal name blocks — never allowlisted around the scheme gate
  if (isBlockedHostname(host)) {
    return {
      ok: false,
      reason: "target host is blocked (internal/metadata hostname)",
    };
  }

  if (allowlist.includes(host)) {
    return { ok: true }; // exact-host allowlist bypass; scheme already enforced
  }

  // IP literals — no DNS
  const literal = isIpLiteral(host.replace(/^\[|\]$/g, ""));
  if (literal === "ipv4") {
    if (isBlockedIpv4(host)) {
      return { ok: false, reason: "target resolves to a private/reserved address" };
    }
    return { ok: true };
  }
  if (literal === "ipv6") {
    if (isBlockedIpv6(host)) {
      return { ok: false, reason: "target resolves to a private/reserved address" };
    }
    return { ok: true };
  }

  // hostname → resolve EVERY address via the injectable resolver
  const resolve = options.resolve ?? defaultResolver;
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolve(host);
  } catch {
    return { ok: false, reason: "target hostname could not be resolved" };
  }
  if (addresses.length === 0) {
    return { ok: false, reason: "target hostname resolved to no addresses" };
  }
  if (!addresses.every(checkResolvedAddress)) {
    return { ok: false, reason: "target resolves to a private/reserved address" };
  }
  return { ok: true };
}

/**
 * Validate a user-supplied target URL before create/update (T08) and before
 * capture (T15). No fetch happens here — DNS only, via the injectable resolver.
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
  return checkUrl(parsed, options);
}

// ---------------------------------------------------------------------------
// redirect-chain validator (capture pre-flight probe)

export interface RedirectChainOptions {
  /** Maximum redirects followed (default 3 per ARCH §4.4). */
  hops?: number;
  /** Response byte cap (default 1 MiB per ARCH §4.4). */
  bytes?: number;
  /** Per-hop fetch timeout (default 5 s per ARCH §4.4). */
  timeoutMs?: number;
  allowlistHosts?: string[];
  resolve?: SsrfResolver;
}

export type RedirectChainResult =
  | { ok: true; finalUrl: string; status: number; contentType: string | null }
  | { ok: false; reason: string };

const DEFAULT_MAX_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_TIMEOUT_MS = 5000;

function isHtmlishContentType(contentType: string | null): boolean {
  // absent content-type → allowed (many origins omit it; the capture still
  // applies its own gates); explicit non-html → refused (ARCH §4.1 "html-ish")
  if (contentType === null) {
    return true;
  }
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime.startsWith("text/") || mime === "application/xhtml+xml";
}

async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<"under-cap" | "over-cap"> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    return "over-cap";
  }
  const body = response.body;
  if (body === null) {
    return "under-cap";
  }
  const reader = body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return "under-cap";
      }
      total += value?.length ?? 0;
      if (total > maxBytes) {
        return "over-cap";
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * Walk the redirect chain of `url` with manual fetches, re-validating EVERY
 * hop (scheme + literal + allowlist + blocklist/DNS) BEFORE fetching it —
 * a private hop is refused with zero requests sent to it. Refuses >3 hops,
 * responses over the byte cap, and final content types that are not html-ish
 * (per ARCH §4.1). Used by the capture pre-flight; `fetchImpl` is injectable
 * (msw in tests; default global fetch in production).
 */
export async function validateRedirectChain(
  fetchImpl: FetchLike,
  url: string,
  options: RedirectChainOptions = {},
): Promise<RedirectChainResult> {
  const maxHops = options.hops ?? 3;
  const maxBytes = options.bytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const validateOptions: ValidateTargetOptions = {
    allowlistHosts: options.allowlistHosts,
    resolve: options.resolve,
  };

  let current = url;
  for (let hop = 0; hop <= maxHops; hop += 1) {
    const verdict = await validateTarget(current, validateOptions);
    if (!verdict.ok) {
      return { ok: false, reason: `redirect chain: ${verdict.reason}` };
    }
    let response: Response;
    try {
      response = await fetchImpl(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, reason: "redirect chain: probe request failed" };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location === null) {
        return { ok: false, reason: "redirect chain: redirect without Location" };
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return { ok: false, reason: "redirect chain: malformed Location" };
      }
      if (hop === maxHops) {
        return { ok: false, reason: "redirect chain: too many redirect hops" };
      }
      current = next.toString();
      continue;
    }

    const contentType = response.headers.get("content-type");
    if (!isHtmlishContentType(contentType)) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        reason: "redirect chain: final response is not an html-ish content type",
      };
    }
    const sizeVerdict = await readCapped(response, maxBytes);
    if (sizeVerdict === "over-cap") {
      return { ok: false, reason: "redirect chain: response exceeds the size cap" };
    }
    return { ok: true, finalUrl: current, status: response.status, contentType };
  }
  return { ok: false, reason: "redirect chain: too many redirect hops" };
}

// ---------------------------------------------------------------------------
// webhook gate (T22 consumer)

export type PublicEndpointOptions = ValidateTargetOptions;

/**
 * Validate an operator-supplied alert webhook URL at fetch time (SEC-01/SEC-06):
 * https-only (the scheme gate is stricter than validateTarget's) plus the full
 * blocklist/DNS treatment. Returns the same result shape as validateTarget.
 */
export async function assertPublicEndpoint(
  url: string,
  options: PublicEndpointOptions = {},
): Promise<ValidateTargetResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "webhook URL is not a valid absolute URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "webhook URL must use https" };
  }
  return checkUrl(parsed, options);
}
