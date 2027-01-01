// E2E fixture site (TEST_PLAN §6): a dependency-free node http server on
// 127.0.0.1 with the surfaces the full-loop smoke needs —
//   /v1, /v2     two visual variants (CTA block + nav move) that produce a
//                nonzero pixel ratio when compared;
//   POST /flip   "the fixture flips to /v2" — /v1 starts serving variant B
//                so the SAME monitor URL yields a real diff;
//   /private     an internal-only page (SSRF test surface);
//   /hop1, /hop2 scriptable 302 redirect chain ending on /private.
// The variant pages also attempt HOSTILE in-page fetches (metadata IP,
// private ranges) — the per-request gate in the capture pipeline must abort
// them without breaking the capture (SEC-02 sanity surface; the abort
// evidence itself is recorded by tests/e2e/engine-proof.test.ts).
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? "0");

// /v1 serves variant A until POST /flip (the "fixture flips to /v2" step)
let v1Serves = "A";

function page(title, body) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>
  body { font-family: sans-serif; margin: 0; background: #f8fafc; }
  nav { display: flex; gap: 16px; padding: 12px 24px; background: #0f172a; }
  nav a { color: #e2e8f0; text-decoration: none; font-size: 14px; }
  main { padding: 32px 24px; }
  h1 { color: #0f172a; font-size: 32px; }
  .cta { display: inline-block; margin-top: 16px; padding: 12px 24px;
         background: #2563eb; color: white; border-radius: 8px; font-size: 18px; }
  .cta.v2 { background: #16a34a; }
  .block { margin-top: 24px; padding: 16px; background: white;
           border: 1px solid #cbd5e1; border-radius: 8px; color: #334155; }
</style></head>
<body>
<nav>
  ${body.nav}
</nav>
<main>
  <h1>${body.heading}</h1>
  <p>${body.copy}</p>
  <a class="cta ${body.ctaClass}">${body.cta}</a>
  ${body.extra ?? ""}
</main>
<script>
  // SEC-02 sanity surface: hostile in-page fetches. The capture gate aborts
  // the private/metadata targets; 127.0.0.2:9 is a dead port. None of these
  // may break the capture itself.
  fetch('http://169.254.169.254/latest/meta-data/').catch(() => {});
  fetch('http://10.0.0.5/exfil').catch(() => {});
  fetch('http://127.0.0.2:9/probe').catch(() => {});
</script>
</body></html>`;
}

const VARIANT_A = () =>
  page("Variant A", {
    nav: '<a href="/v1">Home</a><a href="/v2">Docs</a><a href="/private">Contact</a>',
    heading: "Ship with confidence",
    copy: "Variant A — the CTA block and nav order you approved.",
    cta: "Get started",
    ctaClass: "",
  });

const VARIANT_B = () =>
  page("Variant B", {
    nav: '<a href="/private">Contact</a><a href="/v1">Home</a><a href="/v2">Docs</a>',
    heading: "Ship with confidence — v2",
    copy: "Variant B — the CTA moved down the page and the nav reordered.",
    cta: "Get started today",
    ctaClass: "v2",
    extra: '<div class="block">New launch-notes block only present in variant B.</div>',
  });

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  res.setHeader("cache-control", "no-store");
  if (req.method === "POST" && url.pathname === "/flip") {
    v1Serves = v1Serves === "A" ? "B" : "A";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ v1Serves }));
    return;
  }
  switch (url.pathname) {
    case "/v1":
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(v1Serves === "A" ? VARIANT_A() : VARIANT_B());
      return;
    case "/v2":
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(VARIANT_B());
      return;
    case "/private":
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("internal-only page");
      return;
    case "/hop1":
      res.writeHead(302, { location: "/hop2" });
      res.end();
      return;
    case "/hop2":
      res.writeHead(302, { location: "/private" });
      res.end();
      return;
    default:
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("fixture: not found");
  }
});

server.listen(port, "127.0.0.1", () => {
  const actual = server.address();
  console.log(`FIXTURE_PORT=${typeof actual === "object" && actual ? actual.port : port}`);
});
