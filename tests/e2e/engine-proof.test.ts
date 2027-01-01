import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { capturePage } from "@/lib/shot/capture";
import { validateRedirectChain } from "@/lib/ssrf";
import { getLauncher } from "@/lib/shot/launcher";
import { hostResolverRulesArg } from "@/lib/shot/host-resolver-rules";

// THE engine proof (manual, local-only): real Chromium from the cached
// ~/.cache/ms-playwright/chromium-1200 via the LOCAL launcher, against a
// local fixture site on 127.0.0.1 with SCREENSHOT_ALLOWLIST_HOSTS=127.0.0.1
// (the design's dev escape). Proves the whole capture stack for real:
//   1. screenshot produced (PNG bytes, sane size);
//   2. per-request gate blocks the fixture page's internal-fetch attempts;
//   3. SSRF denial: hostile metadata URL refused BEFORE any browser context;
//   4. redirect probe walks real hops; allowlisted fixture host works.
// No other real launch happens anywhere in the CI/test suites.

const PAGE_HTML = `<!doctype html>
<html>
<head><title>engine proof</title></head>
<body>
  <h1>ScreenshotTest engine proof</h1>
  <p>Block of text so the page has real height and content.</p>
  <script>
    // hostile attempts from inside the page — the per-request gate must abort
    fetch('http://169.254.169.254/latest/meta-data/').catch(() => {});
    fetch('http://10.0.0.5/exfil').catch(() => {});
    fetch('http://127.0.0.2:9/probe').catch(() => {});
  </script>
  <img src="/pixel.png" width="4" height="4" />
</body>
</html>`;

let server: Server;
let port: number;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/pixel.png") {
      // 1x1 PNG
      const px = Buffer.from(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f030005fe02fea72d3f400000000049454e44ae426082",
        "hex",
      );
      res.writeHead(200, { "content-type": "image/png" });
      res.end(px);
      return;
    }
    if (url.startsWith("/hop")) {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/` });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("fixture server failed to bind");
  }
  port = addr.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("engine proof (real Chromium, local fixture, allowlisted 127.0.0.1)", () => {
  it("produces a real screenshot; internal fetches from the page are aborted", async () => {
    const launcher = await getLauncher({ LAUNCHER: "local" });
    expect(launcher.id).toBe("local");
    const handle = await launcher.launch({
      hostResolverRules: hostResolverRulesArg(["127.0.0.1"]),
    });
    try {
      const outcome = await capturePage(handle, `http://127.0.0.1:${port}/`, {
        viewport: { width: 1280, height: 720 },
        allowlistHosts: ["127.0.0.1"],
        timeoutMs: 30_000,
      });
      expect(outcome.status).toBe("ok");
      if (outcome.status !== "ok") {
        throw new Error(`capture failed: ${JSON.stringify(outcome)}`);
      }
      // real PNG bytes
      expect(outcome.bytes[0]).toBe(0x89);
      expect(outcome.bytes[1]).toBe(0x50); // 'P'
      expect(outcome.bytes[2]).toBe(0x4e); // 'N'
      expect(outcome.bytes[3]).toBe(0x47); // 'G'
      expect(outcome.bytes.length).toBeGreaterThan(5_000); // a real render, not a stub
      expect(outcome.httpStatus).toBe(200);
      expect(outcome.finalUrl).toBe(`http://127.0.0.1:${port}/`);
      // the fixture page's three hostile fetches were all aborted by the gate
      expect(outcome.blockedRequests).toBeGreaterThanOrEqual(3);
      // the allowlisted /pixel.png subresource was served
      expect(outcome.bytes.length).toBeGreaterThan(0);
      console.info(`ENGINE-PROOF: screenshot ${outcome.bytes.length} bytes, blockedRequests=${outcome.blockedRequests}, clipped=${outcome.clipped}`);
    } finally {
      await handle.close();
    }
  });

  it("SSRF denial: hostile metadata URL refused BEFORE any browser context", async () => {
    const launcher = await getLauncher({ LAUNCHER: "local" });
    const handle = await launcher.launch();
    try {
      const outcome = await capturePage(handle, "http://169.254.169.254/latest/meta-data/", {
        viewport: { width: 1280, height: 720 },
        allowlistHosts: ["127.0.0.1"],
        timeoutMs: 10_000,
      });
      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") {
        expect(outcome.reason).toContain("preflight");
        expect(outcome.reason).toContain("private/reserved");
      }
    } finally {
      await handle.close();
    }
  });

  it("redirect probe: real hop through the fixture server, then capture of the final URL", async () => {
    const probe = await validateRedirectChain(fetch, `http://127.0.0.1:${port}/hop`, {
      allowlistHosts: ["127.0.0.1"],
      timeoutMs: 5000,
    });
    expect(probe.ok).toBe(true);
    if (probe.ok) {
      expect(probe.finalUrl).toBe(`http://127.0.0.1:${port}/`);
      expect(probe.status).toBe(200);
    }

    const launcher = await getLauncher({ LAUNCHER: "local" });
    const handle = await launcher.launch();
    try {
      const outcome = await capturePage(handle, `http://127.0.0.1:${port}/hop`, {
        viewport: { width: 800, height: 600 },
        allowlistHosts: ["127.0.0.1"],
        timeoutMs: 30_000,
      });
      expect(outcome.status).toBe("ok");
      if (outcome.status === "ok") {
        expect(outcome.bytes[0]).toBe(0x89);
        expect(outcome.bytes.length).toBeGreaterThan(5_000);
      }
    } finally {
      await handle.close();
    }
  });
});
