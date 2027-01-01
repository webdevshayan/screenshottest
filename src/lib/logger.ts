// Redacting logger (BUILD_PLAN T02).
//
// Every log line is a JSON object: { ts, level, requestId, msg, data? }.
// Values whose KEY matches REDACT_KEYS are replaced with "[REDACTED]" at any
// depth (non-string values included), and strings (messages and string
// values) are scrubbed of key=value / key: value / Bearer … secret shapes.
// The redaction is defensive: callers must still never pass secrets in.

const REDACT_KEYS =
  /password|authorization|cookie|token|secret|key|blob_read_write_token|api_key/i;

const KEY_VALUE_SCRUB =
  /(password|authorization|cookie|token|secret|key|blob_read_write_token|api[\s_-]?key)(\s*[=:]\s*)(?!bearer\b)("[^"]*"|'[^']*'|[^\s,;&}"']+)/gi;

const BEARER_SCRUB = /Bearer\s+[A-Za-z0-9._~+/=-]{1,512}/gi;

const REDACTED = "[REDACTED]";
const MAX_DEPTH = 6;

export type LogLevel = "debug" | "info" | "warn" | "error";

/** Scrub secret-shaped substrings out of a string. */
export function scrubString(input: string): string {
  return input
    .replace(BEARER_SCRUB, "Bearer [REDACTED]")
    .replace(KEY_VALUE_SCRUB, (_m, k: string, sep: string) => {
      return `${k}${sep}${REDACTED}`;
    });
}

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return scrubString(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubString(value.message),
      stack: value.stack === undefined ? undefined : scrubString(value.stack),
    };
  }
  if (depth >= MAX_DEPTH) {
    return "[Truncated]";
  }
  if (Array.isArray(value)) {
    seen.add(value);
    const out = value.map((item) =>
      seen.has(item as object) ? "[Circular]" : redactValue(item, depth + 1, seen),
    );
    seen.delete(value);
    return out;
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEYS.test(k)) {
        // every value type under a redacted key is masked, including objects
        out[k] = REDACTED;
      } else {
        out[k] = seen.has(v as object) ? "[Circular]" : redactValue(v, depth + 1, seen);
      }
    }
    seen.delete(value);
    return out;
  }
  // functions / symbols / undefined
  return String(value);
}

/** Deep-redact an arbitrary value for logging (never mutates the input). */
export function redactForLog(value: unknown): unknown {
  return redactValue(value, 0, new WeakSet());
}

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  /** Child logger with additional bound metadata (e.g. a nested requestId). */
  child(meta: Record<string, string>): Logger;
}

interface LoggerOptions {
  requestId?: string;
}

function emit(level: LogLevel, requestId: string | undefined, msg: string, data?: unknown): void {
  const line: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    requestId,
    msg: scrubString(msg),
  };
  if (data !== undefined) {
    line["data"] = redactForLog(data);
  }
  const serialized = JSON.stringify(line);
  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}

function makeLogger(options: LoggerOptions): Logger {
  const baseMeta = { ...(options.requestId ? { requestId: options.requestId } : {}) };
  const log = (level: LogLevel) => (message: string, data?: unknown) =>
    emit(level, baseMeta["requestId"], message, data);
  return {
    debug: log("debug"),
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
    child(meta: Record<string, string>) {
      const merged = { ...baseMeta, ...meta };
      return makeLogger({ requestId: merged["requestId"] });
    },
  };
}

export function createLogger(options: LoggerOptions = {}): Logger {
  return makeLogger(options);
}
