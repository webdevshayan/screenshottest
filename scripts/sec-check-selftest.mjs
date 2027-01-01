// sec:check selftest (BUILD_PLAN T31 AC): sec:check must be GREEN on the full
// repo and FAIL on each planted violation. This script copies the repo's
// audited surface (src/** + package.json + scripts/dep-allowlist.json) into a
// tmp root, verifies the CLEAN copy passes, then plants one violation per
// census rule and asserts the exact rule tag is detected. CI runs it after
// `npm run sec:check`.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEC_CHECK = join(REPO, "scripts", "sec-check.mjs");

function runCheck(root) {
  return spawnSync(process.execPath, [SEC_CHECK, root], { encoding: "utf8" });
}

let failures = 0;
let planted = 0;

function withTmp(fn) {
  const tmp = mkdtempSync(join(tmpdir(), "sec-selftest-"));
  try {
    // minimal audited surface: src/**, package.json, dep allowlist
    cpSync(join(REPO, "src"), join(tmp, "src"), { recursive: true });
    mkdirSync(join(tmp, "scripts"), { recursive: true });
    cpSync(join(REPO, "scripts", "dep-allowlist.json"), join(tmp, "scripts", "dep-allowlist.json"));
    cpSync(join(REPO, "package.json"), join(tmp, "package.json"));
    // fake installed-playwright metadata so the SEC-14 lockstep check runs
    mkdirSync(join(tmp, "node_modules", "playwright-core"), { recursive: true });
    writeFileSync(
      join(tmp, "node_modules", "playwright-core", "browsers.json"),
      JSON.stringify({ browsers: [{ name: "chromium", browserVersion: "143.0.7499.4" }] }),
    );
    fn(tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Plant `mutation` in the tmp copy, run sec:check, assert the tag appears. */
function expectDetected(tag, description, mutation) {
  planted += 1;
  withTmp((tmp) => {
    const clean = runCheck(tmp);
    if (clean.status !== 0) {
      console.error(`selftest FAIL [${tag}] — clean copy already failed before planting ${description}:`);
      console.error(clean.stdout + clean.stderr);
      failures += 1;
      return;
    }
    mutation(tmp);
    const dirty = runCheck(tmp);
    const output = `${dirty.stdout}\n${dirty.stderr}`;
    if (dirty.status === 0) {
      console.error(`selftest FAIL [${tag}] — planted ${description} was NOT detected`);
      failures += 1;
    } else if (!output.includes(tag)) {
      console.error(`selftest FAIL [${tag}] — planted ${description} detected without the ${tag} tag:`);
      console.error(output);
      failures += 1;
    } else {
      console.log(`selftest ok [${tag}] — ${description} detected`);
    }
  });
}

// --- clean baseline: the untouched copy passes -----------------------------
withTmp((tmp) => {
  const clean = runCheck(tmp);
  if (clean.status !== 0) {
    console.error("selftest FAIL — clean tmp copy must pass:");
    console.error(clean.stdout + clean.stderr);
    failures += 1;
  } else {
    console.log("selftest ok [clean] — untouched copy passes the full census");
  }
});

// --- one plant per census rule ---------------------------------------------
expectDetected("SEC-01", "an un-censused ssrf importer", (tmp) => {
  const f = join(tmp, "src", "lib", "slug.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\nimport { validateTarget } from "@/lib/ssrf";\n`);
});

expectDetected("SEC-01", "a webhook channel without the SSRF gate", (tmp) => {
  const f = join(tmp, "src", "lib", "alerts", "webhook.ts");
  writeFileSync(f, readFileSync(f, "utf8").replaceAll("assertPublicEndpoint", "ssrfGate"));
});

expectDetected("SEC-02", "a second page.route( site", (tmp) => {
  const f = join(tmp, "src", "lib", "shot", "capture.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _p = await page.route("**/*", (r) => r);\n`);
});

expectDetected("SEC-02", "an extra fetch( in the vision gateway", (tmp) => {
  const f = join(tmp, "src", "lib", "vision", "gateway.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _r = await fetch("https://api.example.com");\n`);
});

expectDetected("SEC-02", "a stray --host-resolver-rules arg", (tmp) => {
  const f = join(tmp, "src", "lib", "ssrf.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _a = ["--host-resolver-rules=MAP * ~NOTFOUND"];\n`);
});

expectDetected("SEC-03", "a raw getDownloadUrl reference", (tmp) => {
  const f = join(tmp, "src", "components", "DiffImage.tsx");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _u = getDownloadUrl(blob);\n`);
});

expectDetected("SEC-04", "an unscoped monitors accessor", (tmp) => {
  const f = join(tmp, "src", "db", "queries.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\nexport function listMonitorNames() { return []; }\n`);
});

expectDetected("SEC-06", "a variable spread into the alert payload", (tmp) => {
  const f = join(tmp, "src", "lib", "alerts", "payload.ts");
  writeFileSync(f, readFileSync(f, "utf8").replace(
    "...(shareUrl !== null ? { shareUrl } : {}),",
    "...input.extraFields,",
  ));
});

expectDetected("SEC-07", "an HTML-injection sink", (tmp) => {
  const f = join(tmp, "src", "components", "DiffImage.tsx");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _s = { dangerouslySetInnerHTML: { __html: "x" } };\n`);
});

expectDetected("SEC-10", "raw SQL outside bootstrap.ts", (tmp) => {
  const f = join(tmp, "src", "db", "uuid.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _q = "DELETE FROM monitors WHERE id = 1";\n`);
});

expectDetected("SEC-11", "Math.random in the slug module", (tmp) => {
  const f = join(tmp, "src", "lib", "slug.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _r = Math.random();\n`);
});

expectDetected("SEC-13", "the allowlist env in a production env file", (tmp) => {
  writeFileSync(join(tmp, ".env.production"), "SCREENSHOT_ALLOWLIST_HOSTS=127.0.0.1\n");
});

expectDetected("SEC-13", "a protected route missing the rate limiter", (tmp) => {
  const f = join(tmp, "src", "app", "api", "shares", "route.ts");
  writeFileSync(f, readFileSync(f, "utf8")
    .replaceAll('@/lib/ratelimit', '@/lib/limiter')
    .replaceAll("hitRateLimit", "hitLimiter"));
});

expectDetected("SEC-14", "a runtime dep outside the allowlist", (tmp) => {
  const f = join(tmp, "package.json");
  const pkg = JSON.parse(readFileSync(f, "utf8"));
  pkg.dependencies["left-pad"] = "1.3.0";
  writeFileSync(f, JSON.stringify(pkg, null, 2));
});

expectDetected("SEC-14", "a sparticuz/playwright chromium version drift", (tmp) => {
  const f = join(tmp, "package.json");
  const pkg = JSON.parse(readFileSync(f, "utf8"));
  pkg.dependencies["@sparticuz/chromium"] = "144.0.0";
  writeFileSync(f, JSON.stringify(pkg, null, 2));
});

// ---------------------------------------------------------------------------

if (failures > 0) {
  console.error(`sec-check selftest: ${failures}/${planted + 1} scenarios failed`);
  process.exit(1);
}
console.log(`sec-check selftest: all ${planted + 1} scenarios detected correctly (clean + ${planted} plants)`);
