// Uniform error envelope (ARCHITECTURE §13): { error: { code, message } }.
// `message` describes the RULE, never echoes input values.

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "payload_too_large"
  | "rate_limited"
  | "capture_failed"
  | "unavailable"
  | "internal";

export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  payload_too_large: 413,
  rate_limited: 429,
  capture_failed: 502,
  unavailable: 503,
  internal: 500,
};

export interface JsonErrorOptions {
  /** Extra response headers (e.g. Retry-After for 429s). */
  headers?: Record<string, string>;
}

export function jsonError(
  code: ErrorCode,
  message: string,
  statusOverride?: number,
  options?: JsonErrorOptions,
): Response {
  const status = statusOverride ?? ERROR_STATUS[code];
  return new Response(
    JSON.stringify({ error: { code, message } }),
    {
      status,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        ...options?.headers,
      },
    },
  );
}

export function jsonOk(
  data: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

/** 413 when a request body exceeds the 4 KiB API limit (SEC-08). */
export async function readJsonBody(
  request: Request,
  maxBytes = 4096,
): Promise<{ ok: true; body: unknown } | { ok: false; error: Response }> {
  const raw = await request.text();
  if (raw.length > maxBytes) {
    return {
      ok: false,
      error: jsonError("payload_too_large", "request body exceeds the size limit", 413),
    };
  }
  try {
    return { ok: true, body: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, error: jsonError("bad_request", "malformed JSON body") };
  }
}
