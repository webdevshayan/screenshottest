// sec:check — re-checkable security review rules (BUILD_PLAN T10).
// This file is created at T10 (its review AC requires it) and is EXTENDED at
// T31 with the full SEC census (fetch call sites, ssrf import census,
// dep-allowlist conformance, allowlist-env ban in prod config, selftest).
//
// Rules implemented here:
//   SEC-04 (IDOR): every exported queries.ts function whose name mentions a
//     monitored entity must take a userId parameter; the monitors table is
//     only reachable through src/db/** (scoping is the query, SEC-04).
//   SEC-07 (vision hygiene): zero HTML-injection sinks in src/ (invariant
//     I7); visionMd may never reach an injection sink (forward-compatible
//     rule — visionMd lands in a later phase).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const violations = [];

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

// --- SEC-04a: owner-scoped query helpers ---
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

// --- SEC-04b: monitors table access only inside src/db/** ---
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

// --- SEC-07: zero HTML-injection sinks; visionMd never reaches one ---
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

if (violations.length > 0) {
  console.error("sec:check: violations found:");
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
console.log("sec:check: clean (SEC-04 owner-scoping, SEC-07 sink census)");
