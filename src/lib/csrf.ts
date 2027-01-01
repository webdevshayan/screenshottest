// CSRF origin gate (ARCH §10, SEC-05): state-changing verbs require an
// Origin header whose host matches the request Host. Missing Origin on a
// state-changing request → false (403 for the caller). Safe verbs exempt.
//
// Layered posture: SameSite=Lax cookie + this gate + JSON-only bodies.

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** True for verbs that mutate state (and therefore need the origin gate). */
export function isStateChanging(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

function requestHost(request: Request): string {
  const host = request.headers.get("host");
  if (host !== null && host.length > 0) {
    return host;
  }
  try {
    return new URL(request.url).host;
  } catch {
    return "";
  }
}

/**
 * Same-origin check for POST/PATCH/DELETE. Returns true when allowed.
 * - safe verbs → always true
 * - missing/invalid Origin → false
 * - Origin host ≠ request Host → false (port included)
 */
export function assertSameOrigin(request: Request): boolean {
  if (!isStateChanging(request.method)) {
    return true;
  }
  const origin = request.headers.get("origin");
  if (origin === null || origin.length === 0) {
    return false;
  }
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  if (originHost.length === 0) {
    return false;
  }
  return originHost === requestHost(request);
}
