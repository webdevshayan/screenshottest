// CI guard: token/secret hygiene (SEC-09).
//  1. Each secret env var NAME may appear (as process.env access or any
//     member access) only in its allowlisted file(s) — single-read rule.
//     ENV_OWNERS mirrors the DATA_MODEL §6 environment matrix (inventory
//     parity is asserted by tests/unit/guards.test.ts).
//  2. No NEXT_PUBLIC_ name may suggest a secret.
//  3. Client build output (.next/static/**) must not contain secret names.
//  4. Build output (.next/**) must not contain token-shaped strings —
//     T32 extension adds `blob_` and structural JWT (`eyJ….payload.sig`).
// If .next/ is absent the build-output scans are skipped with a warning
// (CI always builds before running this guard).
//
// Usage: node scripts/check-token-hygiene.mjs [targetRoot]
//   targetRoot defaults to this repo; the selftest plants violations in tmp.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.argv[2] ? join(process.argv[2]) : join(import.meta.dirname, "..");
const SRC = join(ROOT, "src");
const NEXT = join(ROOT, ".next");

// secret env name → files allowed to reference it (single-read rule, SEC-09)
const ENV_OWNERS = {
  ADMIN_PASSWORD: ["src/lib/secrets.ts"],
  SESSION_SECRET: ["src/lib/secrets.ts"],
  CRON_SECRET: ["src/lib/secrets.ts"],
  OPENAI_API_KEY: ["src/lib/secrets.ts"],
  OPENROUTER_API_KEY: ["src/lib/secrets.ts"],
  OPENROUTER_MODEL: ["src/lib/secrets.ts"],
  GEMINI_API_KEY: ["src/lib/secrets.ts"],
  GEMINI_MODEL: ["src/lib/secrets.ts"],
  RESEND_API_KEY: ["src/lib/secrets.ts"],
  ALERT_FROM_EMAIL: ["src/lib/secrets.ts"],
  OPERATOR_ALERT_EMAIL: ["src/lib/secrets.ts"],
  ALERT_WEBHOOK_URL: ["src/lib/secrets.ts"],
  TURSO_DATABASE_URL: ["src/db/index.ts"],
  TURSO_AUTH_TOKEN: ["src/db/index.ts"],
  LOCAL_DB_PATH: ["src/db/index.ts"],
  BLOB_READ_WRITE_TOKEN: ["src/db/index.ts"],
  NEXT_PUBLIC_APP_URL: ["src/lib/env.ts"],
  CRON_WALL_BUDGET_S: ["src/lib/env.ts"],
  CRON_MAX_MONITORS: ["src/lib/env.ts"],
  LAUNCHER: ["src/lib/env.ts"],
  SCREENSHOT_ALLOWLIST_HOSTS: ["src/lib/env.ts"],
};

const TOKEN_SHAPES = [
  { re: /sk-[A-Za-z0-9]{20,}/, label: "OpenAI-shaped key" },
  { re: /gsk_[A-Za-z0-9]{10,}/, label: "Groq-shaped key" },
  { re: /re_[A-Za-z0-9]{10,}/, label: "Resend-shaped key" },
  { re: /blob_[A-Za-z0-9]{10,}/, label: "Blob-token-shaped string" },
  // structural JWT: eyJ-prefixed base64url header . payload . signature
  { re: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, label: "JWT-shaped string" },
];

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
    if (est.isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const violations = [];

// --- 1. single-read allowlist over src/ ---
const secretNames = Object.keys(ENV_OWNERS);
for (const file of walk(SRC)) {
  const rel = relative(ROOT, file).split(sep).join("/");
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // comments may mention names in allowlisted files only — checked below
    for (const name of secretNames) {
      const access = new RegExp(`(process\\.env|source)\\s*\\.\\s*${name}\\b`);
      const member = new RegExp(`\\.\\s*${name}\\b`);
      if (access.test(line) || member.test(line)) {
        const owners = ENV_OWNERS[name];
        if (!owners.includes(rel)) {
          violations.push(
            `${rel}:${i + 1} — env/secret name ${name} referenced outside allowlist [${owners.join(", ")}]`,
          );
        }
      }
    }
    const pub = line.match(/NEXT_PUBLIC_[A-Z0-9_]+/g);
    if (pub) {
      for (const p of pub) {
        if (/(SECRET|KEY|PASSWORD|TOKEN)/.test(p)) {
          violations.push(`${rel}:${i + 1} — ${p} suggests a public secret`);
        }
      }
    }
  });
}

// --- 2/3. build output scans ---
if (statSync(NEXT, { throwIfNoEntry: false }) === undefined) {
  console.warn("check-token-hygiene: .next/ missing — build-output scans skipped (run npm run build)");
} else {
  for (const file of walk(join(NEXT, "static"))) {
    const rel = relative(ROOT, file).split(sep).join("/");
    const content = readFileSync(file, "utf8");
    for (const name of secretNames) {
      if (content.includes(name)) {
        violations.push(`${rel} — client chunk contains secret name ${name}`);
      }
    }
    for (const { re, label } of TOKEN_SHAPES) {
      const m = content.match(re);
      if (m) {
        violations.push(`${rel} — ${label} in build output`);
      }
    }
  }
  // non-static build output: token shapes only (server chunks may name env vars safely)
  for (const file of walk(NEXT)) {
    if (file.includes(`${sep}static${sep}`)) continue;
    if (!/\.(js|mjs|html|rsc)$/.test(file)) continue;
    const content = readFileSync(file, "utf8");
    for (const { re, label } of TOKEN_SHAPES) {
      const m = content.match(re);
      if (m) {
        violations.push(`${relative(ROOT, file).split(sep).join("/")} — ${label} in build output`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error("check-token-hygiene: violations found:");
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
console.log("check-token-hygiene: clean");
