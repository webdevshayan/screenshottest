// check-token-hygiene selftest (BUILD_PLAN T32 AC): the guard must be GREEN
// on the repo and FAIL on each planted violation. Copies the audited surface
// (src/**) into a tmp root, builds a fake .next tree, verifies the CLEAN copy
// passes, then plants one violation per hygiene rule and asserts detection.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = join(REPO, "scripts", "check-token-hygiene.mjs");

function runGuard(root) {
  return spawnSync(process.execPath, [GUARD, root], { encoding: "utf8" });
}

let failures = 0;
let planted = 0;

function withTmp(fn) {
  const tmp = mkdtempSync(join(tmpdir(), "tokens-selftest-"));
  try {
    cpSync(join(REPO, "src"), join(tmp, "src"), { recursive: true });
    fn(tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Plant `mutation` in the tmp copy, run the guard, assert detection. */
function expectDetected(tag, description, mutation) {
  planted += 1;
  withTmp((tmp) => {
    const clean = runGuard(tmp);
    if (clean.status !== 0) {
      console.error(`selftest FAIL [${tag}] — clean copy already failed before planting ${description}:`);
      console.error(clean.stdout + clean.stderr);
      failures += 1;
      return;
    }
    mutation(tmp);
    const dirty = runGuard(tmp);
    const output = `${dirty.stdout}\n${dirty.stderr}`;
    if (dirty.status === 0) {
      console.error(`selftest FAIL [${tag}] — planted ${description} was NOT detected`);
      failures += 1;
    } else if (!output.includes(tag)) {
      console.error(`selftest FAIL [${tag}] — planted ${description} detected without the ${tag} marker:`);
      console.error(output);
      failures += 1;
    } else {
      console.log(`selftest ok [${tag}] — ${description} detected`);
    }
  });
}

// --- clean baseline ---------------------------------------------------------
withTmp((tmp) => {
  const clean = runGuard(tmp);
  if (clean.status !== 0) {
    console.error("selftest FAIL — clean tmp copy must pass (build-output scans skipped):");
    console.error(clean.stdout + clean.stderr);
    failures += 1;
  } else {
    console.log("selftest ok [clean] — untouched copy passes");
  }
});

// --- one plant per hygiene rule ---------------------------------------------
expectDetected("outside allowlist", "ADMIN_PASSWORD referenced in a non-owner module", (tmp) => {
  const f = join(tmp, "src", "lib", "slug.ts");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _p = process.env.ADMIN_PASSWORD;\n`);
});

expectDetected("suggests a public secret", "a NEXT_PUBLIC_ name shaped like a secret", (tmp) => {
  const f = join(tmp, "src", "components", "DiffImage.tsx");
  writeFileSync(f, `${readFileSync(f, "utf8")}\n// plant\nconst _k = process.env.NEXT_PUBLIC_API_KEY;\n`);
});

expectDetected("client chunk contains secret name", "a secret NAME inside a client chunk", (tmp) => {
  mkdirSync(join(tmp, ".next", "static", "chunks"), { recursive: true });
  writeFileSync(
    join(tmp, ".next", "static", "chunks", "app.js"),
    "console.log(OPENAI_API_KEY);",
  );
});

expectDetected("OpenAI-shaped key", "an sk- token inside a client chunk", (tmp) => {
  mkdirSync(join(tmp, ".next", "static", "chunks"), { recursive: true });
  writeFileSync(
    join(tmp, ".next", "static", "chunks", "app.js"),
    'const k = "sk-abcdefghijklmnopqrstuvwxyz123456";',
  );
});

expectDetected("Blob-token-shaped string", "a blob_ token in build output", (tmp) => {
  mkdirSync(join(tmp, ".next", "static", "chunks"), { recursive: true });
  writeFileSync(
    join(tmp, ".next", "static", "chunks", "app.js"),
    'const t = "blob_abcdefghijklmnop123456";',
  );
});

expectDetected("JWT-shaped string", "an eyJ…payload.sig JWT in server build output", (tmp) => {
  mkdirSync(join(tmp, ".next", "server"), { recursive: true });
  writeFileSync(
    join(tmp, ".next", "server", "page.js"),
    'const j = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9P";\n',
  );
});

// ---------------------------------------------------------------------------

if (failures > 0) {
  console.error(`check-token-hygiene selftest: ${failures}/${planted + 1} scenarios failed`);
  process.exit(1);
}
console.log(`check-token-hygiene selftest: all ${planted + 1} scenarios detected correctly (clean + ${planted} plants)`);
