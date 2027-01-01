// sec:check — the FULL SEC-01..SEC-14 static census (BUILD_PLAN T31).
//
// Created at T10 with the SEC-04/SEC-07 rules; extended at T31 with the whole
// checklist that SECURITY.md verifies via `npm run sec:check`. Every rule is
// planted-and-detected by scripts/sec-check-selftest.mjs (CI runs both).
//
// Usage: node scripts/sec-check.mjs [targetRoot]
//   targetRoot defaults to this repo; the selftest points it at a tmp copy.
//
// Census contracts (documented in the audited modules' own headers):
//   - src/lib/vision/gateway.ts holds THE literal `fetch(` of src/lib/vision/**
//     (DEV-20); each provider file holds exactly ONE postPinnedJson call.
//   - src/lib/shot/playwright-page.ts is the ONLY module with the literal
//     `page.route(` wiring (DEV-15 — capture.ts registers gates via
//     PageHandle.gateRequests; SECURITY.md's "capture.ts only" predates it).
//   - src/lib/alerts/webhook.ts and email.ts each hold exactly ONE outbound
//     call, routed through the fetchImpl seam (`?? fetch` default); zero
//     literal `fetch(` call sites (the brief's "github gateway" maps to the
//     resend email gateway here — see DEV-30).
//   - `--host-resolver-rules=` is built in ONE module (host-resolver-rules.ts)
//     and consumed only by the two launcher files.
//
// Rules implemented here (SEC-05/08/09/12 have no sec:check AC — their
// verifications are the vitest suites and check:tokens):
//   SEC-01  ssrf import census + assertPublicEndpoint in the webhook channel
//   SEC-02  capture containment census (resolver rules, page.route, fetch)
//   SEC-03  no raw blob URLs outside the blob driver; key grammar single-site
//   SEC-04  owner-scoped queries + monitors table confined to src/db
//   SEC-06  alert payload built from an explicit object literal
//   SEC-07  zero HTML-injection sinks; visionMd never reaches one
//   SEC-10  SQL keywords confined to bootstrap.ts static DDL
//   SEC-11  capability secrets are crypto-only (no Math.random)
//   SEC-13  allowlist env banned from committed configs; limiter census
//   SEC-14  deps ⊆ allowlist (exact pins) + sparticuz/playwright lockstep

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.argv[2]
  ? join(process.argv[2])
  : join(import.meta.dirname, "..");
const violations = [];
const warnings = [];

function walk(dir) {
  const out = [];
  let st;
  try {
    st = statSync(dir);
  } catch {
    return out;
  }
  if (!st.isDirectory()) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const est = statSync(full);
    if (est.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const srcFiles = walk(join(ROOT, "src"));
const rel = (file) => relative(ROOT, file).split(sep).join("/");
/** A line is comment-ish when it only carries docs — census counts skip it. */
const isCommentLine = (line) => /^\s*(\/\/|\*|\/\*|<!--)/.test(line);
const codeLines = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => !isCommentLine(line));

function countMatches(file, re) {
  return codeLines(file).reduce((acc, { line }) => acc + (line.match(re)?.length ?? 0), 0);
}

// ---------------------------------------------------------------------------
// SEC-01 — SSRF census: src/lib/ssrf.ts is the ONLY path by which a URL may
// be user-influenced. Every src importer of ssrf must be a known consumer.
const SSRF_CONSUMERS = [
  "src/lib/shot/capture.ts", // capture pre-flight + per-request gate
  "src/app/api/monitors/route.ts", // create-time target validation
  "src/lib/alerts/webhook.ts", // assertPublicEndpoint at fetch time
  "src/lib/alerts/email.ts", // FetchLike seam (pinned host, no user URL)
  "src/lib/cron/pipeline.ts", // FetchLike/SsrfResolver plumbing
  "src/lib/run/now.ts", // FetchLike/SsrfResolver plumbing
];
const SSRF_IMPORT_RE = /from\s+"(?:@\/lib\/ssrf|\.{1,2}\/(?:lib\/)?ssrf)"/;
for (const file of srcFiles) {
  if (!/\.(ts|tsx)$/.test(file)) continue;
  if (SSRF_IMPORT_RE.test(readFileSync(file, "utf8"))) {
    const path = rel(file);
    if (!SSRF_CONSUMERS.includes(path)) {
      violations.push(`SEC-01: ${path} imports src/lib/ssrf outside the consumer census`);
    }
  }
}
// the webhook channel must gate its user-configured URL at fetch time
const webhookPath = join(ROOT, "src", "lib", "alerts", "webhook.ts");
if (!codeLines(webhookPath).some(({ line }) => /assertPublicEndpoint/.test(line))) {
  violations.push("SEC-01: src/lib/alerts/webhook.ts never references assertPublicEndpoint");
}

// ---------------------------------------------------------------------------
// SEC-02 — capture containment census.
// (a) page.route( literal ONLY in the playwright adapters module (DEV-15)
const PAGE_ROUTE_FILES = srcFiles
  .filter((f) => /\.(ts|tsx)$/.test(f) && countMatches(f, /page\.route\s*\(/) > 0)
  .map(rel);
for (const path of PAGE_ROUTE_FILES) {
  if (path !== "src/lib/shot/playwright-page.ts") {
    violations.push(`SEC-02: ${path} carries a page.route( site (census: playwright-page.ts only)`);
  }
}
if (PAGE_ROUTE_FILES.length === 0) {
  violations.push("SEC-02: no page.route( site found — the per-request gate is missing");
}
// (b) the Chromium DNS pin is BUILT in exactly one module and consumed only
// by the two launchers
const RESOLVER_RULE_FILES = srcFiles
  .filter((f) => /\.(ts|tsx)$/.test(f) && /--host-resolver-rules=/.test(readFileSync(f, "utf8")))
  .map(rel);
for (const path of RESOLVER_RULE_FILES) {
  if (path !== "src/lib/shot/local-launcher.ts" && path !== "src/lib/shot/serverless-launcher.ts") {
    violations.push(
      `SEC-02: ${path} carries the --host-resolver-rules arg (census: the two launchers only)`,
    );
  }
}
const builderFiles = srcFiles
  .filter((f) => /\.(ts|tsx)$/.test(f) && /export function hostResolverRulesArg/.test(readFileSync(f, "utf8")))
  .map(rel);
if (JSON.stringify(builderFiles) !== JSON.stringify(["src/lib/shot/host-resolver-rules.ts"])) {
  violations.push(
    `SEC-02: hostResolverRulesArg defined outside src/lib/shot/host-resolver-rules.ts (${builderFiles.join(", ") || "none"})`,
  );
}
// (c) the outbound fetch census — the pinned gateway call sites only
const FETCH_EXPECT = new Map([
  ["src/lib/vision/gateway.ts", 1], // postPinnedJson — THE vision fetch (DEV-20)
  ["src/lib/alerts/webhook.ts", 0], // fetchImpl seam; `?? fetch` default counted below
  ["src/lib/alerts/email.ts", 0],
]);
const FETCH_ISLANDS = new Set([
  "src/components/LoginForm.tsx", // same-origin client API calls
  "src/components/AddMonitorForm.tsx",
  "src/components/MonitorActions.tsx",
  "src/components/ShareActions.tsx",
]);
for (const file of srcFiles) {
  if (!/\.(ts|tsx)$/.test(file)) continue;
  const path = rel(file);
  const count = countMatches(file, /\bfetch\s*\(/);
  if (FETCH_ISLANDS.has(path)) continue; // client islands call our own API
  if (FETCH_EXPECT.has(path)) {
    const expected = FETCH_EXPECT.get(path);
    if (count !== expected) {
      violations.push(`SEC-02: ${path} has ${count} fetch( site(s), census expects ${expected}`);
    }
  } else if (count > 0) {
    violations.push(`SEC-02: ${path} holds an un-censused fetch( call site`);
  }
}
// the alerts gateways route their single outbound call through the seam
for (const path of ["src/lib/alerts/webhook.ts", "src/lib/alerts/email.ts"]) {
  const file = join(ROOT, ...path.split("/"));
  const seam = countMatches(file, /await\s+fetchImpl\s*\(/);
  const fallback = countMatches(file, /\?\?\s*fetch\b/);
  if (seam !== 1) violations.push(`SEC-02: ${path} must hold exactly one await fetchImpl( call (found ${seam})`);
  if (fallback !== 1) violations.push(`SEC-02: ${path} must default its seam exactly once with ?? fetch (found ${fallback})`);
}
// the vision providers each make exactly ONE gateway call
for (const path of ["src/lib/vision/openai.ts", "src/lib/vision/openrouter.ts", "src/lib/vision/gemini.ts"]) {
  const file = join(ROOT, ...path.split("/"));
  const calls = countMatches(file, /postPinnedJson\s*\(/);
  if (calls !== 1) violations.push(`SEC-02: ${path} must make exactly one postPinnedJson( call (found ${calls})`);
}

// ---------------------------------------------------------------------------
// SEC-03 — storage privacy census: no raw blob capability URLs outside the
// blob driver; the key grammar is defined once.
for (const file of srcFiles) {
  if (!/\.(ts|tsx)$/.test(file)) continue;
  const path = rel(file);
  const content = readFileSync(file, "utf8");
  if (path !== "src/lib/storage/blob-driver.ts") {
    for (const needle of ["getDownloadUrl", "blob.vercel-storage.com"]) {
      if (content.includes(needle)) {
        violations.push(`SEC-03: ${path} references ${needle} outside the blob driver`);
      }
    }
  }
}
const grammarFiles = srcFiles
  .filter((f) => /\.(ts|tsx)$/.test(f) && /\[\\w-\]\{36\}/.test(readFileSync(f, "utf8")))
  .map(rel);
if (JSON.stringify(grammarFiles) !== JSON.stringify(["src/lib/storage/keys.ts"])) {
  violations.push(
    `SEC-03: the storage key grammar lives outside src/lib/storage/keys.ts (${grammarFiles.join(", ") || "none"})`,
  );
}

// ---------------------------------------------------------------------------
// SEC-04 — owner-scoped queries (as created at T10).
const QUERIES = join(ROOT, "src", "db", "queries.ts");
const queriesSrc = readFileSync(QUERIES, "utf8");
const fnRe = /export (?:async )?function (\w+)\(([^)]*)\)/g;
let m;
while ((m = fnRe.exec(queriesSrc)) !== null) {
  const name = m[1];
  const params = m[2] ?? "";
  if (/monitor/i.test(name) && !/\buserId\b/.test(params)) {
    violations.push(
      `SEC-04: queries.ts export ${name}() mentions monitors but takes no userId parameter`,
    );
  }
}
const MONITORS_ACCESS = /\b(from|insert|update|delete)\s*\(\s*monitors\b/;
for (const file of srcFiles) {
  if (!/\.(ts|tsx)$/.test(file)) continue;
  const path = rel(file);
  const content = readFileSync(file, "utf8");
  const lines = content.split("\n");
  lines.forEach((line, i) => {
    if (MONITORS_ACCESS.test(line) && !path.startsWith("src/db/")) {
      violations.push(`SEC-04: ${path}:${i + 1} touches the monitors table outside src/db/`);
    }
  });
}

// ---------------------------------------------------------------------------
// SEC-06 — the alert payload is built from an explicit object literal: every
// spread must target an inline literal or a conditional literal, never an
// untyped variable (`...input` is the pattern the census exists for).
const payloadPath = join(ROOT, "src", "lib", "alerts", "payload.ts");
for (const { line, n } of codeLines(payloadPath)) {
  const bad = line.match(/\.\.\.(?!\(|\{)\w/);
  if (bad) {
    violations.push(`SEC-06: payload.ts:${n} spreads a variable into the alert payload`);
  }
}

// ---------------------------------------------------------------------------
// SEC-07 — zero HTML-injection sinks; visionMd never reaches one (as at T10).
const SINKS = [
  { re: /dangerouslySetInnerHTML/, label: "dangerouslySetInnerHTML" },
  { re: /\.innerHTML\s*=/, label: "innerHTML assignment" },
  { re: /document\.write\s*\(/, label: "document.write" },
];
for (const file of srcFiles) {
  if (!/\.(ts|tsx)$/.test(file)) continue;
  const path = rel(file);
  const lines = readFileSync(file, "utf8").split("\n");
  const hasVisionMd = path.includes("vision");
  lines.forEach((line, i) => {
    for (const { re, label } of SINKS) {
      if (re.test(line)) {
        violations.push(`SEC-07: ${path}:${i + 1} — ${label} (repo count must be 0)`);
      }
    }
    if (hasVisionMd && /visionMd/.test(line)) {
      for (const { re, label } of SINKS) {
        if (re.test(line)) {
          violations.push(`SEC-07: ${path}:${i + 1} — visionMd reaches ${label}`);
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// SEC-10 — SQL keywords confined to bootstrap.ts static DDL; everything else
// in src/db goes through drizzle's typed builders.
const SQL_RE =
  /\b(CREATE\s+(?:TABLE|INDEX|UNIQUE)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX)|INSERT\s+INTO|DELETE\s+FROM|UNION\s+SELECT|SELECT\s+[\w*"']+\s+FROM)\b/i;
for (const file of srcFiles) {
  if (!/\.(ts|tsx)$/.test(file)) continue;
  const path = rel(file);
  if (!path.startsWith("src/db/") || path === "src/db/bootstrap.ts") continue;
  for (const { line, n } of codeLines(file)) {
    if (SQL_RE.test(line)) {
      violations.push(`SEC-10: ${path}:${n} carries raw SQL outside bootstrap.ts DDL`);
    }
  }
}

// ---------------------------------------------------------------------------
// SEC-11 — capability secrets are crypto-only.
for (const path of ["src/lib/slug.ts", "src/lib/storage/signing.ts"]) {
  const file = join(ROOT, ...path.split("/"));
  if (countMatches(file, /Math\.random/) > 0) {
    violations.push(`SEC-11: ${path} uses Math.random (crypto-only census)`);
  }
}

// ---------------------------------------------------------------------------
// SEC-13 — allowlist env banned from committed config files + limiter census.
const CONFIG_PATHS = [
  ".env",
  ".env.local",
  ".env.production",
  ".env.production.local",
  "vercel.json",
  "next.config.ts",
  "package.json",
  "tsconfig.json",
];
for (const wf of walk(join(ROOT, ".github", "workflows"))) {
  CONFIG_PATHS.push(rel(wf));
}
for (const cfgPath of CONFIG_PATHS) {
  const file = join(ROOT, ...cfgPath.split("/"));
  let st;
  try {
    st = statSync(file);
  } catch {
    continue;
  }
  if (!st.isFile()) continue;
  if (readFileSync(file, "utf8").includes("SCREENSHOT_ALLOWLIST_HOSTS")) {
    violations.push(
      `SEC-13: ${cfgPath} references SCREENSHOT_ALLOWLIST_HOSTS — the allowlist env must be unset in production configs (dev/test fixture use only)`,
    );
  }
}
const PROTECTED_ROUTES = [
  "src/app/api/auth/login/route.ts",
  "src/app/api/monitors/route.ts",
  "src/app/api/monitors/[id]/route.ts",
  "src/app/api/monitors/[id]/run/route.ts",
  "src/app/api/monitors/[id]/history/route.ts",
  "src/app/api/shares/route.ts",
];
for (const path of PROTECTED_ROUTES) {
  const file = join(ROOT, ...path.split("/"));
  if (!statSync(file, { throwIfNoEntry: false })) {
    violations.push(`SEC-13: protected route ${path} is missing (limiter census)`);
    continue;
  }
  if (!/ratelimit/.test(readFileSync(file, "utf8"))) {
    violations.push(`SEC-13: protected route ${path} never imports the rate limiter`);
  }
}

// ---------------------------------------------------------------------------
// SEC-14 — dependency policy: exact pins ⊆ allowlist + chromium lockstep.
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const allowlist = JSON.parse(readFileSync(join(ROOT, "scripts", "dep-allowlist.json"), "utf8"));
for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
  const pinned = allowlist.runtime[name];
  if (pinned === undefined) {
    violations.push(`SEC-14: runtime dep ${name} is not in scripts/dep-allowlist.json`);
  } else if (pinned !== version) {
    violations.push(`SEC-14: runtime dep ${name}@${version} drifts from the allowlist pin ${pinned}`);
  }
}
for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
  const pinned = allowlist.dev[name];
  if (pinned === undefined) {
    violations.push(`SEC-14: dev dep ${name} is not in scripts/dep-allowlist.json`);
  } else if (pinned !== version) {
    violations.push(`SEC-14: dev dep ${name}@${version} drifts from the allowlist pin ${pinned}`);
  }
}
// lockstep: @sparticuz/chromium major == the Chromium shipped by playwright-core
const chromiumPin = pkg.dependencies?.["@sparticuz/chromium"];
if (typeof chromiumPin === "string" && /^\d+\./.test(chromiumPin)) {
  const browsersJson = join(ROOT, "node_modules", "playwright-core", "browsers.json");
  if (statSync(browsersJson, { throwIfNoEntry: false })) {
    const browsers = JSON.parse(readFileSync(browsersJson, "utf8")).browsers ?? [];
    const chromium = browsers.find((b) => b.name === "chromium");
    const browserMajor = chromium?.browserVersion?.split(".")[0];
    const pinMajor = chromiumPin.split(".")[0];
    if (chromium && browserMajor !== pinMajor) {
      violations.push(
        `SEC-14: @sparticuz/chromium@${chromiumPin} is out of lockstep with playwright-core's Chromium ${chromium.browserVersion}`,
      );
    }
  } else {
    warnings.push("SEC-14: node_modules/playwright-core/browsers.json missing — lockstep check skipped");
  }
}

// ---------------------------------------------------------------------------

if (violations.length > 0) {
  console.error("sec:check: violations found:");
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
for (const w of warnings) console.warn(`sec:check: ${w}`);
console.log(
  "sec:check: clean (SEC-01/02/03/04/06/07/10/11/13/14 census — fetch sites, ssrf consumers, " +
    "page.route, resolver rules, key grammar, payload literal, sinks, SQL, crypto-only, " +
    "configs, limiters, allowlist, lockstep)",
);
