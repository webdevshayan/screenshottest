import { afterEach, describe, expect, it } from "vitest";
import { capturePage } from "@/lib/shot/capture";
import { hostResolverRulesArg } from "@/lib/shot/host-resolver-rules";
import {
  createFakeLauncher,
  fakePngBytes,
  type FakeLauncherController,
  type FakePageScript,
} from "../helpers/fake-launcher";
import { http, HttpResponse } from "msw";
import { server } from "../helpers/msw-server";

// Capture pipeline (FakeLauncher — network-free, TEST_PLAN §4.5): pre-flight
// rejection before ANY context creation, per-request blocklist gate (scripted
// request events), watchdog breach → timeout + context closed, oversize →
// failed, height-cap clip, happy path with real ssrf wiring (msw for the
// redirect probe of the happy path). Real-browser variants of these
// assertions live in the local-only E2E suite (TEST_PLAN §5).

// synthetic resolver for hostname targets (never real DNS in tests)
const publicDns = {
  "cdn.test": [{ address: "93.184.216.34", family: 4 }],
  "rebindy.test": [{ address: "10.0.0.7", family: 4 }],
  "fixture.test": [{ address: "93.184.216.34", family: 4 }],
} as const;

const resolve = async (hostname: string) => {
  const hit = publicDns[hostname as keyof typeof publicDns];
  if (hit === undefined) {
    throw new Error(`no synthetic address for ${hostname}`);
  }
  return [...hit];
};

const TARGET = "http://fixture.test/page";

function mswHappyHandlers(metadataHits: { count: number }) {
  return [
    http.get(TARGET, () =>
      new Response("<html><body>ok</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    ),
    http.get("http://169.254.169.254/latest/meta-data/", () => {
      metadataHits.count += 1;
      return HttpResponse.text("secret");
    }),
  ];
}

async function captureWithScript(
  script: FakePageScript,
  options: Partial<Parameters<typeof capturePage>[2]> = {},
): Promise<{ controller: FakeLauncherController; outcome: Awaited<ReturnType<typeof capturePage>> }> {
  const controller = createFakeLauncher([script]);
  const outcome = await capturePage(controller.handle, TARGET, {
    viewport: { width: 1280, height: 720 },
    resolve,
    timeoutMs: options.timeoutMs ?? 5000,
    ...options,
  });
  return { controller, outcome };
}

describe("capture pipeline (FakeLauncher)", () => {
  afterEach(() => {
    server.resetHandlers();
  });

  it("happy path: probe via msw, gate continues public subresources, screenshot bytes returned", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const { controller, outcome } = await captureWithScript({
      requests: [{ url: "https://cdn.test/app.js" }],
    });
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      expect(outcome.httpStatus).toBe(200);
      expect(outcome.finalUrl).toBe(TARGET);
      expect(outcome.blockedRequests).toBe(0);
      expect(outcome.clipped).toBe(false);
      expect(outcome.bytes).toEqual(fakePngBytes());
    }
    const page = controller.contexts[0]!.pages[0]!;
    expect(page.continued).toEqual(["https://cdn.test/app.js"]);
    expect(page.screenshotCalls).toHaveLength(1);
    expect(page.screenshotCalls[0]).toEqual({ fullPage: true });
    expect(page.defaultTimeoutMs).toBe(5000);
    expect(metadata.count).toBe(0);
  });

  it("private target aborts BEFORE any context is created (spy: zero contexts)", async () => {
    const controller = createFakeLauncher([{}]);
    const outcome = await capturePage(controller.handle, "http://127.0.0.1:9/", {
      viewport: { width: 1280, height: 720 },
      resolve,
    });
    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.reason).toContain("preflight");
      expect(outcome.reason).toContain("private/reserved");
    }
    expect(controller.contexts).toHaveLength(0);
  });

  it("redirect chain into a private host aborts pre-launch with zero private requests (msw)", async () => {
    const metadata = { count: 0 };
    server.use(
      http.get("http://fixture.test/redirect", () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        }),
      ),
      ...mswHappyHandlers(metadata),
    );
    const controller = createFakeLauncher([{}]);
    const outcome = await capturePage(controller.handle, "http://fixture.test/redirect", {
      viewport: { width: 1280, height: 720 },
      resolve,
    });
    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.reason).toContain("private/reserved");
    }
    expect(controller.contexts).toHaveLength(0);
    expect(metadata.count).toBe(0);
  });

  it("hostname target whose DNS resolves private → failed before launch", async () => {
    const controller = createFakeLauncher([{}]);
    const outcome = await capturePage(controller.handle, "https://rebindy.test/", {
      viewport: { width: 1280, height: 720 },
      resolve,
    });
    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.reason).toContain("private/reserved");
    }
    expect(controller.contexts).toHaveLength(0);
  });

  it("watchdog breach → status timeout + context closed", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const { controller, outcome } = await captureWithScript(
      { gotoHangsUntilClose: true },
      { timeoutMs: 120 },
    );
    expect(outcome.status).toBe("timeout");
    if (outcome.status === "timeout") {
      expect(outcome.reason).toContain("watchdog");
    }
    expect(controller.contexts).toHaveLength(1);
    expect(controller.contexts[0]!.closed).toBe(true);
    const page = controller.contexts[0]!.pages[0]!;
    expect(page.gotoCalls).toHaveLength(1);
  });

  it("interception aborts scripted private-IP and non-special-scheme requests", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const { controller, outcome } = await captureWithScript({
      requests: [
        { url: "http://10.0.0.5/exfiltrate" },
        { url: "data:text/html,hello" },
        { url: "https://cdn.test/style.css" },
      ],
    });
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      expect(outcome.blockedRequests).toBe(2);
    }
    const page = controller.contexts[0]!.pages[0]!;
    expect(page.aborted.sort()).toEqual(["data:text/html,hello", "http://10.0.0.5/exfiltrate"].sort());
    expect(page.continued).toEqual(["https://cdn.test/style.css"]);
  });

  it("gate resolution is memoized for 500 ms (one resolve per host per run)", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const callsByHost = new Map<string, number>();
    const countingResolve = async (hostname: string) => {
      callsByHost.set(hostname, (callsByHost.get(hostname) ?? 0) + 1);
      return [{ address: "93.184.216.34", family: 4 }];
    };
    const controller = createFakeLauncher([
      { requests: [{ url: "https://cdn.test/a.js" }, { url: "https://cdn.test/b.js" }] },
    ]);
    const outcome = await capturePage(controller.handle, TARGET, {
      viewport: { width: 1280, height: 720 },
      resolve: countingResolve,
    });
    expect(outcome.status).toBe("ok");
    // target host: pre-flight + probe (unmemoized); cdn.test: TWO gate
    // requests but exactly ONE memoized resolve inside the gate
    expect(callsByHost.get("fixture.test")).toBe(2);
    expect(callsByHost.get("cdn.test")).toBe(1);
    const page = controller.contexts[0]!.pages[0]!;
    expect(page.continued).toHaveLength(2);
  });

  it("oversize screenshot → status failed, bytes never returned", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const { controller, outcome } = await captureWithScript({ screenshotOversize: true });
    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.reason).toContain("size cap");
    }
    expect(controller.contexts[0]!.pages[0]!.screenshotCalls).toHaveLength(1);
  });

  it("height cap: tall pages screenshot via clip, short pages via fullPage", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const tall = await captureWithScript({ pageHeightPx: 25_000 });
    expect(tall.outcome.status).toBe("ok");
    if (tall.outcome.status === "ok") {
      expect(tall.outcome.clipped).toBe(true);
    }
    expect(tall.controller.contexts[0]!.pages[0]!.screenshotCalls[0]).toEqual({
      fullPage: false,
      clip: { x: 0, y: 0, width: 1280, height: 20_000 },
    });

    const short = await captureWithScript({ pageHeightPx: 719 });
    expect(short.outcome.status).toBe("ok");
    if (short.outcome.status === "ok") {
      expect(short.outcome.clipped).toBe(false);
    }
    expect(short.controller.contexts[0]!.pages[0]!.screenshotCalls[0]).toEqual({
      fullPage: true,
    });
  });

  it("goto error → failed with rule-describing reason; run continues (loop never aborts)", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const { controller, outcome } = await captureWithScript({ gotoError: "net::ERR_CONNECTION_REFUSED" });
    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.reason).toContain("ERR_CONNECTION_REFUSED");
    }
    expect(controller.contexts[0]!.closed).toBe(true);
  });

  it("late settle (> 2 s) is tolerated — outcome still ok", async () => {
    const metadata = { count: 0 };
    server.use(...mswHappyHandlers(metadata));
    const { outcome } = await captureWithScript({ settleMs: 3000 });
    expect(outcome.status).toBe("ok");
  });
});

describe("host-resolver-rules builder", () => {
  it("MAP * ~NOTFOUND with one EXCLUDE per host", () => {
    expect(hostResolverRulesArg(["Example.com"])).toBe("MAP * ~NOTFOUND , EXCLUDE example.com");
    expect(hostResolverRulesArg(["a.test", "b.test"])).toBe(
      "MAP * ~NOTFOUND , EXCLUDE a.test , EXCLUDE b.test",
    );
  });

  it("empty host list → blanket NOTFOUND (browser speaks to nothing)", () => {
    expect(hostResolverRulesArg([])).toBe("MAP * ~NOTFOUND");
    expect(hostResolverRulesArg(["", "  "])).toBe("MAP * ~NOTFOUND");
  });
});
