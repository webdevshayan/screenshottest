// CI guard: client bundle budget. Sums gzip size of all .next/static/**.js
// and fails above the budget (default 500 KB; BUNDLE_BUDGET_KB overrides).
// T26 extension: the TrendChart island (dependency-free SVG chart) must stay
// under 5 KB gzip — the island's chunks are identified by the "TrendChart"
// client-reference string that survives minification; a build without the
// island fails the guard.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const STATIC = join(ROOT, ".next", "static");
const BUDGET_KB = Number(process.env["BUNDLE_BUDGET_KB"] ?? 500);
const ISLAND_NAME = "TrendChart";
const ISLAND_BUDGET_KB = Number(process.env["ISLAND_BUDGET_KB"] ?? 5);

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

if (statSync(STATIC, { throwIfNoEntry: false }) === undefined) {
  console.warn("check-bundle-size: .next/static missing — run npm run build first");
  process.exit(0);
}

let totalGzip = 0;
const files = walk(STATIC).filter((f) => f.endsWith(".js"));
for (const file of files) {
  totalGzip += gzipSync(readFileSync(file)).length;
}
const totalKB = totalGzip / 1024;

console.log(
  `check-bundle-size: ${files.length} client JS files, ${totalKB.toFixed(1)} KB gzip total (budget ${BUDGET_KB} KB)`,
);

if (totalKB > BUDGET_KB) {
  console.error("check-bundle-size: budget exceeded");
  for (const file of files) {
    const kb = gzipSync(readFileSync(file)).length / 1024;
    if (kb > totalKB / 10) {
      console.error(`  ${relative(ROOT, file).split(sep).join("/")}: ${kb.toFixed(1)} KB`);
    }
  }
  process.exit(1);
}

// --- T26: TrendChart island budget ---
const islandChunks = files.filter((f) => readFileSync(f, "utf8").includes(ISLAND_NAME));
if (islandChunks.length === 0) {
  console.error(`check-bundle-size: ${ISLAND_NAME} island chunk not found in .next/static — island missing from the build?`);
  process.exit(1);
}
const islandGzipKB =
  islandChunks.reduce((acc, f) => acc + gzipSync(readFileSync(f)).length, 0) / 1024;
console.log(
  `check-bundle-size: ${ISLAND_NAME} island in ${islandChunks.length} chunk(s), ${islandGzipKB.toFixed(1)} KB gzip (budget ${ISLAND_BUDGET_KB} KB)`,
);
if (islandGzipKB > ISLAND_BUDGET_KB) {
  console.error(`check-bundle-size: ${ISLAND_NAME} island budget exceeded`);
  for (const file of islandChunks) {
    console.error(`  ${relative(ROOT, file).split(sep).join("/")}: ${(gzipSync(readFileSync(file)).length / 1024).toFixed(1)} KB`);
  }
  process.exit(1);
}
