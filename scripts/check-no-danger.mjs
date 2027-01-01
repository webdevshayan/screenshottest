// CI guard: zero HTML-injection sinks (invariant I7, SEC-07).
// Fails when `dangerouslySetInnerHTML` or an `innerHTML` assignment appears
// anywhere under src/ (tests may reference the guard itself).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "src");

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walk(full));
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const PATTERNS = [
  { re: /dangerouslySetInnerHTML/, label: "dangerouslySetInnerHTML" },
  { re: /\.innerHTML\s*=/, label: "innerHTML assignment" },
  { re: /document\.write\s*\(/, label: "document.write" },
];

const violations = [];
for (const file of walk(SRC)) {
  const rel = relative(ROOT, file).split(sep).join("/");
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const { re, label } of PATTERNS) {
      if (re.test(line)) {
        violations.push(`${rel}:${i + 1} — ${label}`);
      }
    }
  });
}

if (violations.length > 0) {
  console.error("check-no-danger: HTML-injection sinks found (repo count must be 0):");
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
console.log("check-no-danger: clean (0 sinks)");
