import { afterEach, describe, expect, it } from "vitest";
import { validateRedirectChain, type SsrfResolver } from "@/lib/ssrf";
import { http, HttpResponse } from "msw";
import { server } from "../helpers/msw-server";

// SEC-01 redirect-chain validator — msw-driven hop chains, network-free.
// Each hop is re-validated BEFORE it is fetched: a redirect into a private
// address must be refused with ZERO requests to the private host. Hop cap 3,
// response ≤1 MiB, html-ish final content type (ARCH §4.1).

// Hostnames here are never resolved: tests inject a synthetic resolver that
// answers every hostname with a public IP, so msw interception fully covers
// the network surface (msw handles start.test / mid.test / ...).
const publicDns: SsrfResolver = async () => [
  { address: "93.184.216.34", family: 4 },
];

let privateHits = 0;

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

function html(status = 200, body = "<html><body>ok</body></html>"): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

describe("redirect-chain validator (msw hop chains)", () => {
  afterEach(() => {
    privateHits = 0;
  });

  it("walks a public → public chain and reports the final URL", async () => {
    server.use(
      http.get("http://start.test/entry", () =>
        redirect("http://mid.test/landing"),
      ),
      http.get("http://mid.test/landing", () => html()),
    );
    const result = await validateRedirectChain(fetch, "http://start.test/entry", {
      resolve: publicDns,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.finalUrl).toBe("http://mid.test/landing");
      expect(result.status).toBe(200);
      expect(result.contentType).toBe("text/html; charset=utf-8");
    }
  });

  it("refuses a redirect into a private/metadata host BEFORE fetching it", async () => {
    server.use(
      http.get("http://start.test/hop", () =>
        redirect("http://169.254.169.254/latest/meta-data/"),
      ),
      http.get("http://start.test/hop-to-lan", () =>
        redirect("http://10.0.0.5/x"),
      ),
      // the private hosts are handled — any hit proves the guard failed
      http.get("http://169.254.169.254/latest/meta-data/", () => {
        privateHits += 1;
        return html();
      }),
      http.get("http://10.0.0.5/x", () => {
        privateHits += 1;
        return html();
      }),
    );
    const metadata = await validateRedirectChain(fetch, "http://start.test/hop", {
      resolve: publicDns,
    });
    expect(metadata.ok).toBe(false);
    if (!metadata.ok) {
      expect(metadata.reason).toContain("private/reserved");
    }
    const internal = await validateRedirectChain(fetch, "http://start.test/hop-to-lan", {
      resolve: publicDns,
    });
    expect(internal.ok).toBe(false);
    expect(privateHits).toBe(0); // zero requests to the private hosts (msw counts)
  });

  it("re-validates every hop: public → public → private is refused at hop 2", async () => {
    server.use(
      http.get("http://start.test/chain", () => redirect("http://mid.test/step")),
      http.get("http://mid.test/step", () => redirect("http://lan-host.test/pwn")),
      http.get("http://lan-host.test/pwn", () => {
        privateHits += 1;
        return html();
      }),
    );
    const result = await validateRedirectChain(fetch, "http://start.test/chain", {
      resolve: async (host) =>
        host === "lan-host.test"
          ? [{ address: "192.168.1.10", family: 4 }]
          : [{ address: "93.184.216.34", family: 4 }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("private/reserved");
    }
    expect(privateHits).toBe(0);
  });

  it("enforces the 3-hop cap", async () => {
    server.use(
      http.get("http://a.test/", () => redirect("http://b.test/")),
      http.get("http://b.test/", () => redirect("http://c.test/")),
      http.get("http://c.test/", () => redirect("http://d.test/")),
      http.get("http://d.test/", () => redirect("http://e.test/")),
      http.get("http://e.test/", () => html()),
    );
    const result = await validateRedirectChain(fetch, "http://a.test/", {
      resolve: publicDns,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("too many redirect hops");
    }
  });

  it("allows exactly 3 hops then a final response", async () => {
    server.use(
      http.get("http://a.test/", () => redirect("http://b.test/")),
      http.get("http://b.test/", () => redirect("http://c.test/")),
      http.get("http://c.test/", () => redirect("http://d.test/")),
      http.get("http://d.test/", () => html()),
    );
    const result = await validateRedirectChain(fetch, "http://a.test/", {
      resolve: publicDns,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.finalUrl).toBe("http://d.test/");
    }
  });

  it("refuses final responses above the 1 MiB cap (header- and stream-based)", async () => {
    server.use(
      http.get("http://big.test/declared", () =>
        new Response("<html></html>", {
          status: 200,
          headers: {
            "content-type": "text/html",
            "content-length": String(2 * 1024 * 1024),
          },
        }),
      ),
      http.get("http://big.test/streamed", () => {
        const bytes = new Uint8Array(1024 * 1024 + 1); // no content-length
        return new Response(bytes, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }),
    );
    const declared = await validateRedirectChain(fetch, "http://big.test/declared", {
      resolve: publicDns,
    });
    expect(declared.ok).toBe(false);
    if (!declared.ok) {
      expect(declared.reason).toContain("size cap");
    }
    const streamed = await validateRedirectChain(fetch, "http://big.test/streamed", {
      resolve: publicDns,
    });
    expect(streamed.ok).toBe(false);
    if (!streamed.ok) {
      expect(streamed.reason).toContain("size cap");
    }
  });

  it("refuses non-html-ish final content types; tolerates a missing one", async () => {
    server.use(
      http.get("http://ct.test/json", () =>
        HttpResponse.json({ hello: "world" }),
      ),
      http.get("http://ct.test/no-type", () => new Response("<html></html>")),
      http.get("http://ct.test/xhtml", () =>
        new Response("<html></html>", {
          status: 200,
          headers: { "content-type": "application/xhtml+xml" },
        }),
      ),
    );
    const json = await validateRedirectChain(fetch, "http://ct.test/json", {
      resolve: publicDns,
    });
    expect(json.ok).toBe(false);
    if (!json.ok) {
      expect(json.reason).toContain("html-ish");
    }
    const noType = await validateRedirectChain(fetch, "http://ct.test/no-type", {
      resolve: publicDns,
    });
    expect(noType.ok).toBe(true);
    const xhtml = await validateRedirectChain(fetch, "http://ct.test/xhtml", {
      resolve: publicDns,
    });
    expect(xhtml.ok).toBe(true);
  });

  it("fail-closed when the probe fetch fails (dead host, timeout)", async () => {
    server.use(
      http.get("http://dead.test/", () => {
        return HttpResponse.error();
      }),
    );
    const result = await validateRedirectChain(fetch, "http://dead.test/", {
      resolve: publicDns,
      timeoutMs: 500,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("probe request failed");
    }
  });

  it("honors the allowlist for redirect hops (E2E fixture dependency)", async () => {
    server.use(
      http.get("http://127.0.0.1/entry", () =>
        redirect("http://127.0.0.1/v2"),
      ),
      http.get("http://127.0.0.1/v2", () => html()),
    );
    const result = await validateRedirectChain(fetch, "http://127.0.0.1/entry", {
      resolve: publicDns,
      allowlistHosts: ["127.0.0.1"],
    });
    expect(result.ok).toBe(true);
  });

  it("the first URL itself is validated (private start refused with zero fetches)", async () => {
    let fetched = 0;
    server.use(
      http.get("http://10.9.9.9/", () => {
        fetched += 1;
        return html();
      }),
    );
    const result = await validateRedirectChain(fetch, "http://10.9.9.9/", {
      resolve: publicDns,
    });
    expect(result.ok).toBe(false);
    expect(fetched).toBe(0);
  });
});
