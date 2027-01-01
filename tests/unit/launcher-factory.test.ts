import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Launcher abstraction (T14) — selection matrix + import-shape assertions via
// module stubs. NO real browser launches anywhere in this suite (TEST_PLAN §1):
// playwright / playwright-core / @sparticuz/chromium are module-stubbed, and
// vitest inlines them so the mocks reach the dynamically imported launchers.

const pw = vi.hoisted(() => {
  const page = {
    route: vi.fn(async (path?: string, handler?: unknown) => {
      void path;
      void handler;
    }),
    goto: vi.fn(async (url?: string, opts?: unknown) => {
      void url;
      void opts;
      return { status: () => 200 };
    }),
    waitForNetworkIdle: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => 720),
    screenshot: vi.fn(async () => Buffer.from([1, 2, 3])),
    setDefaultTimeout: vi.fn((ms?: number) => {
      void ms;
    }),
    close: vi.fn(async () => undefined),
    url: vi.fn(() => "https://example.test/final"),
  };
  const context = {
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => undefined),
  };
  const browser = {
    newContext: vi.fn(async (opts?: unknown) => {
      void opts;
      return context;
    }),
    close: vi.fn(async () => undefined),
  };
  const launch = vi.fn(async (opts?: Record<string, unknown>) => {
    void opts;
    return browser;
  });
  return { page, context, browser, launch };
});

const sparticuz = vi.hoisted(() => {
  const self = {
    args: ["--no-sandbox", "--disable-dev-shm-usage"] as string[],
    executablePath: vi.fn(async () => "/tmp/sparticuz-chrome"),
    setGraphicsMode: true,
  };
  return self;
});

vi.mock("playwright", () => ({ chromium: { launch: pw.launch } }));
vi.mock("playwright-core", () => ({ chromium: { launch: pw.launch } }));
vi.mock("@sparticuz/chromium", () => ({ default: sparticuz }));

import { getLauncher, selectLauncher } from "@/lib/shot/launcher";

const SRC = join(import.meta.dirname, "..", "..", "src");

describe("launcher factory — selection matrix", () => {
  it("explicit LAUNCHER wins over platform detection", () => {
    expect(selectLauncher({ LAUNCHER: "serverless", VERCEL: "1" })).toBe("serverless");
    expect(selectLauncher({ LAUNCHER: "local", VERCEL: "1" })).toBe("local");
  });

  it("VERCEL (any non-empty value) selects the serverless launcher", () => {
    expect(selectLauncher({ VERCEL: "1" })).toBe("serverless");
    expect(selectLauncher({ VERCEL: "" })).toBe("local");
  });

  it("LOCAL_LAUNCHER=1 and PLAYWRIGHT_BROWSERS_PATH select local", () => {
    expect(selectLauncher({ LOCAL_LAUNCHER: "1" })).toBe("local");
    expect(selectLauncher({ PLAYWRIGHT_BROWSERS_PATH: "/tmp/pw" })).toBe("local");
  });

  it("defaults to local (dev/test); VERCEL beats dev hints", () => {
    expect(selectLauncher({})).toBe("local");
    expect(selectLauncher({ LOCAL_LAUNCHER: "1", VERCEL: "1" })).toBe("serverless");
  });
});

describe("launcher factory — local launcher (module-stubbed playwright)", () => {
  beforeEach(() => {
    pw.launch.mockClear();
    pw.browser.newContext.mockClear();
    pw.context.newPage.mockClear();
    pw.page.route.mockClear();
  });

  it("produces a BrowserHandle delegating to chromium.launch (headless default)", async () => {
    const launcher = await getLauncher({ LAUNCHER: "local" });
    expect(launcher.id).toBe("local");
    const handle = await launcher.launch();
    expect(pw.launch).toHaveBeenCalledWith({ headless: true });
    expect(typeof handle.newContext).toBe("function");
    expect(typeof handle.close).toBe("function");
  });

  it("newContext(viewport) → context → page wiring, and the gate is registered via route", async () => {
    const launcher = await getLauncher({ LAUNCHER: "local" });
    const handle = await launcher.launch();
    const context = await handle.newContext({ width: 1280, height: 720 });
    expect(pw.browser.newContext).toHaveBeenCalledWith({
      viewport: { width: 1280, height: 720 },
    });
    const page = await context.newPage();
    const gate = vi.fn<(request: { url: string }) => Promise<void>>(async () => undefined);
    await page.gateRequests(gate);
    expect(pw.page.route).toHaveBeenCalledWith("**/*", expect.any(Function));

    // the adapter maps route objects onto the InterceptedRequest shape
    const routeCallback = pw.page.route.mock.calls[0]![1] as (route: unknown) => Promise<void>;
    let gatedUrl = "";
    gate.mockImplementation(async (request) => {
      gatedUrl = request.url;
    });
    await routeCallback({
      request: () => ({ url: () => "https://target.test/page" }),
      abort: vi.fn(async () => undefined),
      continue: vi.fn(async () => undefined),
    });
    expect(gatedUrl).toBe("https://target.test/page");
  });

  it("passes --host-resolver-rules through to chromium args when provided", async () => {
    const launcher = await getLauncher({ LAUNCHER: "local" });
    await launcher.launch({ hostResolverRules: "MAP * ~NOTFOUND , EXCLUDE example.com" });
    expect(pw.launch).toHaveBeenCalledWith({
      headless: true,
      args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE example.com"],
    });
  });
});

describe("launcher factory — serverless launcher (module-stubbed sparticuz)", () => {
  beforeEach(() => {
    pw.launch.mockClear();
    sparticuz.executablePath.mockClear();
  });

  it("graphics off, executablePath resolved, exact launch options", async () => {
    const launcher = await getLauncher({ LAUNCHER: "serverless" });
    expect(launcher.id).toBe("serverless");
    const handle = await launcher.launch();
    expect(sparticuz.setGraphicsMode).toBe(false);
    expect(sparticuz.executablePath).toHaveBeenCalled();
    expect(pw.launch).toHaveBeenCalledWith({
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      executablePath: "/tmp/sparticuz-chrome",
      headless: true,
    });
    expect(typeof handle.newContext).toBe("function");
    expect(typeof handle.close).toBe("function");
  });

  it("appends --host-resolver-rules after the sparticuz arg set", async () => {
    const launcher = await getLauncher({ LAUNCHER: "serverless" });
    await launcher.launch({ hostResolverRules: "MAP * ~NOTFOUND , EXCLUDE fixture.test" });
    const call = pw.launch.mock.calls[0]![0] as unknown as { args?: string[] };
    expect(call.args).toBeDefined();
    expect(call.args![call.args!.length - 1]).toBe(
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE fixture.test",
    );
    expect(call.args!.slice(0, 2)).toEqual(["--no-sandbox", "--disable-dev-shm-usage"]);
  });
});

describe("grep guards — playwright import shapes (T14)", () => {
  it("full `playwright` is imported ONLY by local-launcher.ts", () => {
    const local = readFileSync(join(SRC, "lib/shot/local-launcher.ts"), "utf8");
    expect(local).toContain('from "playwright";');

    for (const file of [
      "lib/shot/serverless-launcher.ts",
      "lib/shot/launcher.ts",
      "lib/shot/types.ts",
      "lib/shot/playwright-page.ts",
    ]) {
      const content = readFileSync(join(SRC, file), "utf8");
      expect(content, file).not.toMatch(/from "playwright";/);
    }
  });

  it("playwright-core is imported only by serverless-launcher.ts (runtime) and playwright-page.ts (type-only)", () => {
    const serverless = readFileSync(join(SRC, "lib/shot/serverless-launcher.ts"), "utf8");
    expect(serverless).toContain('from "playwright-core";');
    const page = readFileSync(join(SRC, "lib/shot/playwright-page.ts"), "utf8");
    expect(page).toMatch(/import type \{[^}]*\} from "playwright-core";/);
    expect(page).not.toMatch(/import \{/);
    const factory = readFileSync(join(SRC, "lib/shot/launcher.ts"), "utf8");
    expect(factory).not.toMatch(/playwright-core/);
  });

  it("next.config.ts keeps the browser packages external to the bundler", () => {
    const config = readFileSync(join(import.meta.dirname, "..", "..", "next.config.ts"), "utf8");
    expect(config).toContain('serverExternalPackages: ["@sparticuz/chromium", "playwright-core"]');
  });
});
