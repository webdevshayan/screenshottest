import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { bootstrapSchema } from "./bootstrap";
import * as schema from "./schema";

// DB layer client (invariant I4 — one data-layer code path):
//   prod: Turso (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN)
//   dev/test: local libsql file (LOCAL_DB_PATH, file:-scheme or :memory:)
//
// Env vars read here (allowlisted by check:tokens): TURSO_DATABASE_URL,
// TURSO_AUTH_TOKEN, LOCAL_DB_PATH. Lazy — no client is created at import time
// so tests can set env before the first call and `next build` stays inert.

export type DbMode = "turso" | "local";

interface ResolvedDbConfig {
  url: string;
  authToken: string | undefined;
  mode: DbMode;
}

function resolveDbConfig(
  source: Record<string, string | undefined> = process.env,
): ResolvedDbConfig {
  const isProd = (source.NODE_ENV ?? "development") === "production";
  const tursoUrl = source.TURSO_DATABASE_URL;
  const tursoToken = source.TURSO_AUTH_TOKEN;
  const localPath = source.LOCAL_DB_PATH;

  if (tursoUrl !== undefined && tursoUrl.length > 0) {
    return { url: tursoUrl, authToken: tursoToken, mode: "turso" };
  }

  if (localPath !== undefined && localPath.length > 0) {
    // portfolioforge deploy lesson: LOCAL_DB_PATH must be a file:-scheme URL
    if (!localPath.startsWith("file:") && localPath !== ":memory:") {
      throw new Error(
        "LOCAL_DB_PATH must use the file: scheme (e.g. file:.data/local.db) or be ':memory:'",
      );
    }
    return { url: localPath, authToken: undefined, mode: "local" };
  }

  if (isProd) {
    throw new Error(
      "Missing TURSO_DATABASE_URL in production (set it or provide LOCAL_DB_PATH)",
    );
  }
  // dev default (documented): local file under .data/ (gitignored)
  return { url: "file:.data/local.db", authToken: undefined, mode: "local" };
}

function createDb(client: Client) {
  return drizzle(client, { schema });
}

export type Db = ReturnType<typeof createDb>;

interface CachedDb {
  client: Client;
  dbPromise: Promise<Db>;
}

let cached: CachedDb | null = null;

function getOrCreateCached(): CachedDb {
  if (cached === null) {
    const config = resolveDbConfig(process.env);
    const client = createClient({
      url: config.url,
      authToken: config.authToken,
    });
    cached = {
      client,
      dbPromise: (async () => {
        await bootstrapSchema(client);
        return createDb(client);
      })(),
    };
  }
  return cached;
}

/**
 * The application database handle: drizzle over the libsql client, with the
 * idempotent schema bootstrapped (single-flight). Routes/tests `await getDb()`.
 */
export async function getDb(): Promise<Db> {
  return getOrCreateCached().dbPromise;
}

/** Raw libsql client (rate limiter, storage driver). Bootstraps lazily. */
export async function getDbClient(): Promise<Client> {
  await getDb();
  return getOrCreateCached().client;
}

/**
 * DB mode for healthz — derived from configuration WITHOUT touching the
 * database or creating a client.
 */
export function getDbMode(
  source: Record<string, string | undefined> = process.env,
): DbMode {
  return resolveDbConfig(source).mode;
}

/**
 * BLOB_READ_WRITE_TOKEN — presence selects the Vercel Blob storage driver
 * (ARCH §6.2). Read HERE per the env-access allowlist (check:tokens); the
 * value never leaves this module — callers use the boolean-style resolver.
 */
export function resolveBlobToken(
  source: Record<string, string | undefined> = process.env,
): string | undefined {
  const token = source.BLOB_READ_WRITE_TOKEN;
  return token !== undefined && token.length > 0 ? token : undefined;
}
