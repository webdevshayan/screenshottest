import { z } from "zod";
import { parseScheduleInput } from "./schedule-input";

// Monitor create/update schemas (SEC-08): https-or-http URLs with host-syntax
// + literal-hostname gates (pre-DNS), viewport 320–3840, restricted 5-field
// cron grammar, threshold 0.1–100, name ≤80 defaulting to the hostname.
// strip-unknown is zod's default — hostile/extra keys never survive.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Hostname literals blocked BEFORE any DNS work (SEC-01 pre-check). */
const BLOCKED_HOST_PATTERNS: ReadonlyArray<RegExp> = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /^metadata\./i, // metadata.google.internal and friends
  /^metadata$/i,
];

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  return BLOCKED_HOST_PATTERNS.some((re) => re.test(host));
}

const schemeMessage = "URL must use http or https";
const urlMessage = "URL must be a valid absolute URL with a syntactically valid host";
const blockedHostMessage = "URL host is not allowed (internal or metadata hostnames are blocked)";

const urlSchema = z
  .string()
  .min(1, urlMessage)
  .max(2000, "URL is too long (max 2000 characters)")
  .transform((v) => v.trim())
  .refine((v) => {
    try {
      const parsed = new URL(v);
      return (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        parsed.hostname.length > 0;
    } catch {
      return false;
    }
  }, schemeMessage)
  .refine((v) => {
    try {
      const parsed = new URL(v);
      // syntactic host sanity: letters/digits/dots/hyphens/colons only,
      // no spaces, no path-looking hostnames, no userinfo tricks on http(s)
      return /^[a-z0-9._-]+(:\d+)?$/i.test(parsed.hostname) && !parsed.hostname.includes("..");
    } catch {
      return false;
    }
  }, urlMessage)
  .refine((v) => {
    try {
      return !isBlockedHostname(new URL(v).hostname);
    } catch {
      return false;
    }
  }, blockedHostMessage);

const viewportDimension = z
  .number({ message: "viewport dimensions must be numbers" })
  .int("viewport dimensions must be integers")
  .min(320, "viewport dimensions must be between 320 and 3840")
  .max(3840, "viewport dimensions must be between 320 and 3840");

const thresholdSchema = z
  .number({ message: "threshold must be a number" })
  .min(0.1, "threshold must be between 0.1 and 100")
  .max(100, "threshold must be between 0.1 and 100");

const scheduleSchema = z
  .string()
  .min(1, "schedule must be a restricted 5-field cron expression or 'daily'")
  .max(100, "schedule expression is too long")
  .refine((v) => parseScheduleInput(v) !== null, {
    message: "schedule must be a restricted 5-field cron (minute hour dom month dow)",
  })
  .transform((v) => parseScheduleInput(v)?.source ?? v);

const nameSchema = z
  .string()
  .trim()
  .min(1, "name must be 1-80 characters")
  .max(80, "name must be 1-80 characters");

function hostnameOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "monitor";
  }
}

export const MonitorCreateSchema = z
  .object({
    url: urlSchema,
    name: nameSchema.optional(),
    viewportW: viewportDimension,
    viewportH: viewportDimension,
    scheduleCron: scheduleSchema,
    thresholdPct: thresholdSchema,
  })
  .transform((value) => ({
    ...value,
    // default name = hostname (≤80 guaranteed: hosts are shorter than 80)
    name: value.name ?? hostnameOf(value.url),
  }));

export type MonitorCreateInput = z.input<typeof MonitorCreateSchema>;
export type MonitorCreateParsed = z.output<typeof MonitorCreateSchema>;

const uuidShape = z
  .string()
  .refine((v) => UUID_RE.test(v), { message: "baseline run id must be a UUID" });

export const MonitorUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    scheduleCron: scheduleSchema.optional(),
    thresholdPct: thresholdSchema.optional(),
    status: z.enum(["active", "paused"], { message: "status must be active or paused" }).optional(),
    baselineRunId: z.union([uuidShape, z.null()], { message: "baselineRunId must be a UUID or null" }).optional(),
    viewportW: viewportDimension.optional(),
    viewportH: viewportDimension.optional(),
  });

export type MonitorUpdateParsed = z.output<typeof MonitorUpdateSchema>;

export function isUuidShape(value: string): boolean {
  return UUID_RE.test(value);
}

/** Human-readable, non-echoing zod failure message for envelopes. */
export function firstIssueMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) {
    return "invalid request body";
  }
  const path = issue.path.map(String).join(".");
  return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
}
