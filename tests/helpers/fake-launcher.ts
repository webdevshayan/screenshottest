import type {
  BrowserHandle,
  BrowserLauncher,
  ContextHandle,
  LaunchOptions,
  PageHandle,
  RequestGate,
  ScreenshotOptions,
  ViewportSpec,
} from "@/lib/shot/types";

// FakeLauncher (TEST_PLAN §1/§4.5): BrowserHandle stub with scripted PNGs,
// scripted request events, and timeout simulation — proves the capture
// pipeline network-free with NO browser anywhere in CI. Each newContext
// consumes the next script entry; the page replays the script through the
// real capture gate so interception logic is exercised for real.

/** Canned minimal PNG-shaped bytes (magic header + filler). */
export function fakePngBytes(sizeBytes = 64): Uint8Array {
  const bytes = new Uint8Array(sizeBytes);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

export interface FakePageScript {
  /** goto() result status (default 200). */
  gotoStatus?: number | null;
  /** goto() never resolves until the context closes (watchdog simulation). */
  gotoHangsUntilClose?: boolean;
  /** goto() rejects with this message. */
  gotoError?: string;
  /** page screenshot bytes (default fakePngBytes()). */
  screenshotBytes?: Uint8Array;
  /** shortcut: 8 MB + 1 screenshot bytes (oversize path). */
  screenshotOversize?: boolean;
  /** document scroll height (default 720). */
  pageHeightPx?: number;
  /** waitForNetworkIdle duration; > timeoutMs simulates a never-idle page. */
  settleMs?: number;
  /** requests fired through the capture gate after goto resolves. */
  requests?: Array<{ url: string }>;
}

export interface FakePageRecord {
  script: FakePageScript;
  gate: RequestGate | null;
  gotoCalls: Array<{ url: string; timeoutMs?: number }>;
  aborted: string[];
  continued: string[];
  screenshotCalls: ScreenshotOptions[];
  defaultTimeoutMs: number | null;
  closed: boolean;
}

export interface FakeContextRecord {
  viewport: ViewportSpec | null;
  pages: FakePageRecord[];
  closed: boolean;
}

export interface FakeLauncherController {
  launcher: BrowserLauncher;
  /** The (single) handle launcher.launch() returns — inject into capturePage. */
  handle: BrowserHandle;
  contexts: FakeContextRecord[];
  launchCalls: LaunchOptions[];
  browserClosed: boolean;
}

export function createFakeLauncher(scripts: FakePageScript[]): FakeLauncherController {
  const contexts: FakeContextRecord[] = [];
  const launchCalls: LaunchOptions[] = [];
  let browserClosed = false;
  let contextIndex = 0;

  const makePage = (contextRecord: FakeContextRecord, script: FakePageScript): PageHandle => {
    const record: FakePageRecord = {
      script,
      gate: null,
      gotoCalls: [],
      aborted: [],
      continued: [],
      screenshotCalls: [],
      defaultTimeoutMs: null,
      closed: false,
    };
    contextRecord.pages.push(record);
    const closeWaiters: Array<() => void> = [];

    const runGate = async (url: string): Promise<void> => {
      const gate = record.gate;
      if (gate === null) {
        throw new Error("fake page: gateRequests not registered before goto");
      }
      await gate({
        url,
        abort: async () => {
          record.aborted.push(url);
        },
        continue: async () => {
          record.continued.push(url);
        },
      });
    };

    return {
      gateRequests: async (gate) => {
        record.gate = gate;
      },
      goto: async (url, options) => {
        record.gotoCalls.push({ url, timeoutMs: options?.timeoutMs });
        if (script.gotoError !== undefined) {
          throw new Error(script.gotoError);
        }
        if (script.gotoHangsUntilClose === true) {
          await new Promise<never>((_resolve, reject) => {
            closeWaiters.push(() => reject(new Error("fake page closed during goto")));
          });
        }
        for (const request of script.requests ?? []) {
          await runGate(request.url);
        }
        return { status: script.gotoStatus ?? 200, url };
      },
      waitForNetworkIdle: async ({ timeoutMs }) => {
        const settleMs = script.settleMs ?? 0;
        if (settleMs > timeoutMs) {
          throw new Error("network idle timeout");
        }
        await new Promise((resolve) => setTimeout(resolve, settleMs));
      },
      pageHeightPx: async () => script.pageHeightPx ?? 720,
      screenshot: async (options) => {
        record.screenshotCalls.push(options);
        if (script.screenshotOversize === true) {
          return new Uint8Array(8 * 1024 * 1024 + 1);
        }
        return script.screenshotBytes ?? fakePngBytes();
      },
      setDefaultTimeoutMs: (ms) => {
        record.defaultTimeoutMs = ms;
      },
      close: async () => {
        record.closed = true;
        for (const waiter of closeWaiters) {
          waiter();
        }
      },
    };
  };

  const handle: BrowserHandle = {
    newContext: async (viewport) => {
      const contextRecord: FakeContextRecord = { viewport, pages: [], closed: false };
      contexts.push(contextRecord);
      const script = scripts[contextIndex] ?? {};
      contextIndex += 1;
      const context: ContextHandle = {
        newPage: async () => makePage(contextRecord, script),
        close: async () => {
          contextRecord.closed = true;
        },
      };
      return context;
    },
    close: async () => {
      browserClosed = true;
    },
  };

  const launcher: BrowserLauncher = {
    id: "local",
    launch: async (options) => {
      launchCalls.push(options ?? {});
      return handle;
    },
  };

  return {
    launcher,
    handle,
    contexts,
    launchCalls,
    get browserClosed() {
      return browserClosed;
    },
  };
}
