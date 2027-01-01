// E2E runner harness (BUILD_PLAN T33): spawns the local fixture site and the
// production app (`next build` + `next start`) against a tmp libsql file DB,
// and tears everything down. LOCAL-ONLY — CI never runs this (zero browsers,
// documented in the CI workflow and TEST_PLAN §7).
//
// Environment handed to `next start`:
//   LOCAL_DB_PATH=file:{tmp}/e2e.db        — isolated libsql file
//   SCREENSHOT_ALLOWLIST_HOSTS=127.0.0.1   — the fixture host (dev/test ONLY;
//                                            prod MUST be unset — SEC-13)
//   ADMIN_PASSWORD / SESSION_SECRET        — throwaway operator credentials
//   NEXT_PUBLIC_APP_URL                    — build-time inlined share origin
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as netCreateServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const E2E_PASSWORD = "e2e-operator-password";

/** Grab an ephemeral free port (bind 0, read, release). */
export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = netCreateServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

/** Spawn a child, resolve on clean exit; reject with collected output on failure. */
function runCommand(cmd: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (c) => (output += String(c)));
    child.stderr.on("data", (c) => (output += String(c)));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} timed out after ${timeoutMs}ms:\n${output.slice(-2000)}`));
    }, timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited ${code}:\n${output.slice(-2000)}`));
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/** Start tests/fixtures/site/server.mjs; resolve with its actual port. */
export function startFixture(): Promise<{ port: number; proc: ChildProcess }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [join(REPO, "tests", "fixtures", "site", "server.mjs"), "0"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const onData = (c: Buffer) => {
      output += String(c);
      const m = output.match(/FIXTURE_PORT=(\d+)/);
      if (m) {
        proc.stdout.off("data", onData);
        resolve({ port: Number(m[1]), proc });
      }
    };
    proc.stdout.on("data", onData);
    proc.once("exit", (code) => reject(new Error(`fixture exited early (${code}):\n${output}`)));
    setTimeout(() => reject(new Error(`fixture never reported a port:\n${output}`)), 10_000).unref();
  });
}

export interface AppHarness {
  port: number;
  baseUrl: string;
  dbPath: string;
  tmpDir: string;
  proc: ChildProcess;
  /** Server stdout+stderr so far (diagnostics on failure). */
  logs: () => string;
  dispose: () => Promise<void>;
}

/** `next build` + `next start` with the E2E env; waits for /api/healthz. */
export async function buildAndStartApp(): Promise<AppHarness> {
  const tmpDir = mkdtempSync(join(tmpdir(), "st-e2e-"));
  const dbPath = `file:${join(tmpDir, "e2e.db")}`;
  const appPort = await findFreePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    LOCAL_DB_PATH: dbPath,
    SCREENSHOT_ALLOWLIST_HOSTS: "127.0.0.1",
    ADMIN_PASSWORD: E2E_PASSWORD,
    SESSION_SECRET: "0123456789abcdef0123456789abcdef",
    CRON_SECRET: "e2e-cron-secret-0123456789abcdef",
    NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  };

  await runCommand("npm", ["run", "build"], env, 300_000);

  const proc = spawn(
    process.execPath,
    [join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(appPort)],
    { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let procOutput = "";
  proc.stdout.on("data", (c) => (procOutput += String(c)));
  proc.stderr.on("data", (c) => (procOutput += String(c)));

  // readiness: poll /api/healthz with REAL fetch (no msw in this config)
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const deadline = Date.now() + 60_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/healthz`);
      if (res.ok) {
        const body = (await res.json()) as { ok?: boolean };
        if (body.ok === true) {
          ready = true;
          break;
        }
      }
    } catch {
      // server not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) {
    proc.kill("SIGKILL");
    rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`next start never became healthy:\n${procOutput.slice(-2000)}`);
  }

  return {
    port: appPort,
    baseUrl,
    dbPath,
    tmpDir,
    proc,
    logs: () => procOutput,
    dispose: async () => {
      proc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve());
        setTimeout(resolve, 5_000).unref();
      });
      rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

export interface Fixture {
  port: number;
  baseUrl: string;
  /** POST /flip — the "fixture flips to /v2" step. */
  flip: () => Promise<void>;
  dispose: () => Promise<void>;
}

export async function startFixtureHarness(): Promise<Fixture> {
  const { port, proc } = await startFixture();
  const dispose = async () => {
    proc.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      proc.once("exit", () => resolve());
      setTimeout(resolve, 5_000).unref();
    });
  };
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    flip: async () => {
      const res = await fetch(`http://127.0.0.1:${port}/flip`, { method: "POST" });
      if (!res.ok) throw new Error("fixture /flip failed");
    },
    dispose,
  };
}
