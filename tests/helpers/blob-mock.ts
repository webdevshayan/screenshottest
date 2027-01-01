import { http, type RequestHandler, HttpResponse } from "msw";

// In-memory mock of the Vercel Blob backend for network-free tests (TEST_PLAN
// §4.4). Faithful to the real 2.9.0 wire protocol observed in the SDK dist:
//   PUT  {API}/?pathname=…   → JSON { url, pathname, contentType, … }
//   GET  {API}/?prefix=…&limit=… → JSON { cursor, hasMore, blobs: [...] }
//   GET  {API}/?url=…        → JSON head metadata
//   POST {API}/delete        → JSON {}
//   GET  https://{store}.public.blob.vercel-storage.com/{pathname} → bytes
// The mock store simulates addRandomSuffix: true (suffix inserted before the
// extension) so driver-side prefix mapping is exercised honestly.
//
// vi.mock("undici", …) in the consuming test files forwards the SDK's undici
// fetch to globalThis.fetch, which msw intercepts (msw does NOT patch the
// undici package's fetch directly).

export const FAKE_BLOB_TOKEN = "vercel_blob_rw_storemock0123456789";
export const FAKE_BLOB_API_URL = "http://blob-api.test";
export const FAKE_BLOB_STORE_HOST = "https://storemock0123456789.public.blob.vercel-storage.com";

export interface CapturedBlobPut {
  pathname: string;
  access: string | null;
  addRandomSuffix: string | null;
  contentType: string | null;
  authorization: string | null;
}

export interface BlobMock {
  /** stored objects keyed by STORED (suffixed) pathname */
  store: Map<string, { bytes: Uint8Array; contentType: string }>;
  puts: CapturedBlobPut[];
  deletedUrls: string[][];
  handlers: RequestHandler[];
}

function randomSuffix(): string {
  // deterministic-ish unique suffix (crypto fine; uniqueness is all we need)
  return globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 8);
}

export function createBlobMock(): BlobMock {
  const store = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const puts: CapturedBlobPut[] = [];
  const deletedUrls: string[][] = [];

  const handlers: RequestHandler[] = [
    http.put(`${FAKE_BLOB_API_URL}/`, async ({ request }) => {
      const url = new URL(request.url);
      const pathname = url.searchParams.get("pathname");
      if (pathname === null) {
        return new HttpResponse(null, { status: 400 });
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      const contentType = request.headers.get("x-content-type") ?? "application/octet-stream";
      puts.push({
        pathname,
        access: request.headers.get("x-vercel-blob-access"),
        addRandomSuffix: request.headers.get("x-add-random-suffix"),
        contentType: request.headers.get("x-content-type"),
        authorization: request.headers.get("authorization"),
      });
      // simulate the real server's addRandomSuffix behavior
      const stored = pathname.replace(/\.png$/, "") + `_${randomSuffix()}.png`;
      store.set(stored, { bytes, contentType });
      return HttpResponse.json({
        url: `${FAKE_BLOB_STORE_HOST}/${stored}`,
        downloadUrl: `${FAKE_BLOB_STORE_HOST}/${stored}?download=1`,
        pathname: stored,
        contentType,
        contentDisposition: "",
        etag: "mock-etag",
      });
    }),

    http.get(`${FAKE_BLOB_API_URL}/`, ({ request }) => {
      const url = new URL(request.url);
      const headUrl = url.searchParams.get("url");
      if (headUrl !== null) {
        const pathname = headUrl.replace(`${FAKE_BLOB_STORE_HOST}/`, "");
        const object = store.get(pathname);
        if (object === undefined) {
          return HttpResponse.json({ code: "not_found" }, { status: 404 });
        }
        return HttpResponse.json({
          url: headUrl,
          downloadUrl: `${headUrl}?download=1`,
          pathname,
          size: object.bytes.length,
          contentType: object.contentType,
          contentDisposition: "",
          cacheControl: "",
          uploadedAt: new Date().toISOString(),
          etag: "mock-etag",
        });
      }
      const prefix = url.searchParams.get("prefix") ?? "";
      const blobs = Array.from(store.entries())
        .filter(([pathname]) => pathname.startsWith(prefix))
        .map(([pathname, object]) => ({
          url: `${FAKE_BLOB_STORE_HOST}/${pathname}`,
          downloadUrl: `${FAKE_BLOB_STORE_HOST}/${pathname}?download=1`,
          pathname,
          size: object.bytes.length,
          uploadedAt: new Date().toISOString(),
          etag: "mock-etag",
        }));
      return HttpResponse.json({ cursor: null, hasMore: false, blobs });
    }),

    http.post(`${FAKE_BLOB_API_URL}/delete`, async ({ request }) => {
      const body = (await request.json()) as { urls?: string[] };
      const urls = body.urls ?? [];
      deletedUrls.push(urls);
      for (const url of urls) {
        const pathname = url.replace(`${FAKE_BLOB_STORE_HOST}/`, "");
        store.delete(pathname);
      }
      return HttpResponse.json({});
    }),

    http.get(`${FAKE_BLOB_STORE_HOST}/*`, ({ request }) => {
      const pathname = new URL(request.url).pathname.slice(1);
      const object = store.get(decodeURIComponent(pathname));
      if (object === undefined) {
        return new HttpResponse(null, { status: 404 });
      }
      return new HttpResponse(new Uint8Array(object.bytes), {
        status: 200,
        headers: { "content-type": object.contentType },
      });
    }),
  ];

  return { store, puts, deletedUrls, handlers };
}

/** Set/unset the blob-test env matrix (factory selection + SDK endpoints). */
export function applyBlobTestEnv(): void {
  process.env["BLOB_READ_WRITE_TOKEN"] = FAKE_BLOB_TOKEN;
  process.env["VERCEL_BLOB_API_URL"] = FAKE_BLOB_API_URL;
}

export function clearBlobTestEnv(): void {
  delete process.env["BLOB_READ_WRITE_TOKEN"];
  delete process.env["VERCEL_BLOB_API_URL"];
}
