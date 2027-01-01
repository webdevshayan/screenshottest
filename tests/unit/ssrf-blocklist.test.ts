import { describe, expect, it } from "vitest";
import {
  assertPublicEndpoint,
  isBlockedIpv4,
  isBlockedIpv6,
  validateTarget,
  type SsrfResolver,
} from "@/lib/ssrf";

// SEC-01 blocklist matrix — synthetic resolver, network-free. Every listed
// range (boundary + interior + broadcast edge), IPv6 + mapped forms, encoded
// IPv4 forms (WHATWG-normalized), literal hostname blocks pre-DNS, the scheme
// gate (never allowlisted around), multi-address hosts, and allowlist
// semantics (exact-host only).

let resolveCalls = 0;
const resolve: SsrfResolver = async () => {
  resolveCalls += 1;
  return [{ address: "93.184.216.34", family: 4 }];
};

const blockedIpv4 = [
  "0.0.0.0", "0.1.2.3", // 0.0.0.0/8
  "10.0.0.0", "10.255.255.255", // 10/8
  "100.64.0.0", "100.64.0.1", "100.127.255.255", // 100.64/10 (CGNAT)
  "127.0.0.0", "127.0.0.1", "127.255.255.254", // 127/8
  "169.254.0.0", "169.254.169.254", // link-local / metadata
  "172.16.0.0", "172.31.0.1", // 172.16/12 interior
  "192.0.0.1", // 192.0.0/24
  "192.168.0.0", "192.168.255.255",
  "198.18.0.1", "198.19.255.255", // benchmark 198.18/15
  "224.0.0.1", "239.255.255.255", // multicast 224/4
  "240.0.0.1", "249.0.0.1", "255.255.255.255", // reserved 240/4 + broadcast
];

const allowedIpv4 = [
  "8.8.8.8", "1.1.1.1", "9.9.9.9",
  "100.63.255.255", "100.128.0.0", // outside CGNAT on both sides
  "172.32.0.1", // just outside 172.16/12
  "192.0.1.1", // outside 192.0.0/24
  "198.20.0.1", // outside 198.18/15
  "223.255.255.255", // just below 224/4
];

const blockedIpv6 = [
  "::", "::1",
  "fc00::1", "fd00::1", "fdff::ffff", // fc00::/7 ULA
  "fe80::1", "febf::ffff", // fe80::/10
  "ff02::1", "ff0e::1", // ff00::/8 multicast
  "64:ff9b::10.0.0.1", "64:ff9b::a00:1", // NAT64
  "::ffff:10.0.0.1", "::ffff:0a00:0001", "::ffff:a00:1", // IPv4-mapped (private)
  "::ffff:127.0.0.1",
];

const allowedIpv6 = [
  "2001:4860:4860::8888",
  "2606:4700::1",
  "fec0::1", // fec0::/10 is NOT in the SEC-01 list (site-local was deprecated)
];

describe("ssrf blocklist — IPv4 ranges", () => {
  it.each(blockedIpv4)("blocks %s", async (ip) => {
    expect(isBlockedIpv4(ip)).toBe(true);
    expect((await validateTarget(`http://${ip}/`)).ok).toBe(false);
  });

  it.each(allowedIpv4)("allows %s", (ip) => {
    expect(isBlockedIpv4(ip)).toBe(false);
  });
});

describe("ssrf blocklist — IPv6 + mapped forms", () => {
  it.each(blockedIpv6)("blocks %s", (ip) => {
    expect(isBlockedIpv6(ip)).toBe(true);
  });

  it.each(allowedIpv6)("allows %s", (ip) => {
    expect(isBlockedIpv6(ip)).toBe(false);
  });

  it("blocks mapped PUBLIC addresses too — ::ffff:0:0/96 is on the SEC-01 list", () => {
    expect(isBlockedIpv6("::ffff:8.8.8.8")).toBe(true);
    expect(isBlockedIpv6("::ffff:806:808")).toBe(true); // hex form of 8.8.8.8
  });

  it("fails closed on unparseable IPv6", () => {
    expect(isBlockedIpv6("not-an-ip:")).toBe(true);
  });

  it("blocks bracketed IPv6 URL literals without DNS", async () => {
    const noDns: SsrfResolver = async () => {
      throw new Error("DNS must not be consulted for IP literals");
    };
    expect((await validateTarget("http://[::1]/", { resolve: noDns })).ok).toBe(false);
    expect((await validateTarget("http://[fe80::1]/", { resolve: noDns })).ok).toBe(false);
    expect((await validateTarget("http://[2001:4860:4860::8888]/", { resolve: noDns })).ok).toBe(true);
  });
});

describe("ssrf blocklist — encoded IPv4 forms (WHATWG normalization)", () => {
  it("blocks decimal / octal / hex / short forms before DNS", async () => {
    const noDns: SsrfResolver = async () => {
      throw new Error("DNS must not be consulted for numeric hosts");
    };
    for (const url of [
      "http://2130706433/", // decimal 127.0.0.1
      "http://0177.0.0.1/", // octal
      "http://0x7f000001/", // hex
      "http://0x7f.0.0.1/", // mixed hex
      "http://127.1/", // short form
      "http://0/", // 0.0.0.0
    ]) {
      expect(await validateTarget(url, { resolve: noDns })).toEqual({
        ok: false,
        reason: "target resolves to a private/reserved address",
      });
    }
  });
});

describe("ssrf blocklist — hostname literals blocked pre-DNS", () => {
  it("blocks localhost, *.localhost, *.local, metadata.* without resolving", async () => {
    for (const url of [
      "http://localhost/",
      "http://api.localhost/",
      "https://dashboard.local/app",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://metadata.svc.internal/",
    ]) {
      expect((await validateTarget(url, { resolve })).ok).toBe(false);
    }
    expect(resolveCalls).toBe(0);
  });
});

describe("ssrf scheme gate — never bypassable", () => {
  it("rejects non-special schemes before any DNS", async () => {
    for (const url of [
      "file:///etc/passwd",
      "data:text/html,hello",
      "javascript:alert(1)",
      "ftp://example.com/file",
      "gopher://example.com",
      "not a url",
    ]) {
      expect((await validateTarget(url, { resolve })).ok).toBe(false);
    }
    expect(resolveCalls).toBe(0);
  });
});

describe("ssrf — DNS treatment of hostnames", () => {
  it("allows a hostname whose single resolved address is public", async () => {
    expect((await validateTarget("https://example.com/", { resolve })).ok).toBe(true);
    expect(resolveCalls).toBe(1);
  });

  it("blocks a hostname with one private address among many", async () => {
    const mixed: SsrfResolver = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.9", family: 4 },
      { address: "2606:4700::1", family: 6 },
    ];
    expect((await validateTarget("https://rebindy.test/", { resolve: mixed })).ok).toBe(false);
  });

  it("blocks a hostname resolving to a private IPv6", async () => {
    const v6: SsrfResolver = async () => [{ address: "fc00::1", family: 6 }];
    expect((await validateTarget("https://v6internal.test/", { resolve: v6 })).ok).toBe(false);
  });

  it("fails closed on resolver errors and empty answers", async () => {
    const failing: SsrfResolver = async () => {
      throw new Error("SERVFAIL");
    };
    const empty: SsrfResolver = async () => [];
    expect((await validateTarget("https://dead.test/", { resolve: failing })).ok).toBe(false);
    expect((await validateTarget("https://empty.test/", { resolve: empty })).ok).toBe(false);
  });
});

describe("ssrf — allowlist escape hatch (exact hosts only, scheme still enforced)", () => {
  it("bypasses the blocklist for the exact listed host (E2E fixture dependency)", async () => {
    const noDns: SsrfResolver = async () => {
      throw new Error("DNS must not run for allowlisted hosts");
    };
    expect(
      (await validateTarget("http://127.0.0.1:8080/v1", { allowlistHosts: ["127.0.0.1"], resolve: noDns })).ok,
    ).toBe(true);
    expect(
      (await validateTarget("https://fixture.local.test/", { allowlistHosts: ["fixture.local.test"], resolve: noDns })).ok,
    ).toBe(true);
  });

  it("does NOT bypass for sibling hosts or subdomains", async () => {
    const noDns: SsrfResolver = async () => {
      throw new Error("DNS must run for non-exact hosts");
    };
    expect(
      (await validateTarget("http://127.0.0.2/", { allowlistHosts: ["127.0.0.1"], resolve: noDns })).ok,
    ).toBe(false);
    const publicDns: SsrfResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    // sub.example.com is NOT exact example.com → goes through DNS (public → ok)
    expect(
      (await validateTarget("https://sub.example.com/", { allowlistHosts: ["example.com"], resolve: publicDns })).ok,
    ).toBe(true);
    // a private resolution is still blocked even though the parent is listed
    const privateDns: SsrfResolver = async () => [{ address: "10.0.0.1", family: 4 }];
    expect(
      (await validateTarget("https://sub.example.com/", { allowlistHosts: ["example.com"], resolve: privateDns })).ok,
    ).toBe(false);
  });

  it("never bypasses the scheme gate, even for listed hosts", async () => {
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://127.0.0.1/x",
      "data:text/plain,hi",
    ]) {
      expect(
        (await validateTarget(url, { allowlistHosts: ["127.0.0.1"], resolve })).ok,
      ).toBe(false);
    }
  });

  it("never bypasses the literal-hostname blocks, even if listed", async () => {
    expect(
      (await validateTarget("http://localhost/", { allowlistHosts: ["localhost"], resolve })).ok,
    ).toBe(false);
    expect(
      (await validateTarget("http://metadata.google.internal/", { allowlistHosts: ["metadata.google.internal"], resolve })).ok,
    ).toBe(false);
  });
});

describe("assertPublicEndpoint — webhook gate (SEC-01/SEC-06)", () => {
  it("enforces https-only before the blocklist", async () => {
    expect((await assertPublicEndpoint("http://example.com/hook")).ok).toBe(false);
    expect((await assertPublicEndpoint("http://169.254.169.254/hook")).ok).toBe(false);
    expect((await assertPublicEndpoint("javascript:alert(1)")).ok).toBe(false);
    expect((await assertPublicEndpoint("not a url")).ok).toBe(false);
  });

  it("allows https public endpoints and blocks https private literals", async () => {
    expect((await assertPublicEndpoint("https://hooks.example.com/x", { resolve })).ok).toBe(true);
    expect((await assertPublicEndpoint("https://10.0.0.5/hook")).ok).toBe(false);
    expect((await assertPublicEndpoint("https://127.0.0.1:9/hook")).ok).toBe(false);
    expect((await assertPublicEndpoint("https://metadata.google.internal/hook")).ok).toBe(false);
  });
});
