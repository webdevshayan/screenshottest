# Changelog

All notable changes to ScreenshotTest.ai. The format follows Keep a Changelog;
versions are SemVer. This is the v0.1.0 initial release entry — the full
task-level history lives in git (one commit per BUILD_PLAN task, T01–T34).

## [0.1.0] — 2027-01-02

### Added
- **Auth + monitors (T02–T10):** zod env matrix, server-only secrets module,
  redacting logger; drizzle schema + idempotent bootstrap + healthz; CI
  pipeline with hygiene guards; error envelope + fail-closed DB rate limiter;
  HMAC session cookies + CSRF origin gate; login flow with bcrypt compare and
  operator bootstrap; owner-scoped monitor CRUD with strict validation.
- **Screenshot engine (T11–T16):** storage interface + libsql/Blob drivers
  with key grammar; HMAC private serving route (≤600 s expiring URLs,
  `private, no-store`); full SSRF blocklist (IPv4/IPv6, mapped forms,
  hostname literals) + redirect-chain validator; browser launcher abstraction
  (Playwright local, sparticuz serverless); capture pipeline (pre-flight,
  per-request gate, watchdog, size/height caps); daily cron pipeline with
  due-check scheduling, wall budgets, deferral.
- **Diff engine (T17–T21):** PNG imaging + pixelmatch core; region
  clustering; vision-oriented image ops; vision provider interface +
  deterministic pixel-only provider; OpenAI/OpenRouter/Gemini gateways
  (pinned hosts, zod-validated responses); run→diff pipeline with baseline
  policy (first-run baseline, pinning, fallbacks).
- **Alerts (T22–T24):** uniform payload (no secrets/storage URLs); SSRF-gated
  webhook channel; Resend email channel (msw-verified; runtime verification
  deferred); 6 h dedup + ≤10/invocation cap wired into cron and run-now.
- **History, trend, share (T25–T28):** history API + monitor detail page with
  expiring image URLs; dependency-free SVG TrendChart island (<5 KB gzip);
  unguessable share slugs + public /d/[slug] view (noindex, revocable);
  run-now action, baseline pinning, empty/partial states.
- **Phase 6 (T29–T34):** static landing + pricing pages ($19/mo · 20
  monitors, beta honesty strip), sitemap + robots (private surfaces
  disallowed), SEO metadata (title template, OG/Twitter, canonicals);
  accessibility pass (labels/aria wiring, focus-visible baseline, skip link,
  table scopes/captions, chart text alternative, reduced-motion-gated chart
  entry, contrast audit — all token pairs ≥4.5:1); `sec:check` extended to
  the full SEC-01..SEC-14 census with a planted-violation selftest; secret
  hygiene extension (blob_/JWT shapes) + security headers (XFO DENY, nosniff,
  Referrer-Policy) + cookie re-audit; local-only E2E full-loop smoke (real
  Chromium, fixture site, security-header + containment proof); v0.1.0
  release docs with deploy handoff.

### Security
- Full SEC-01..SEC-14 automated verification via `npm run sec:check` +
  guard scripts (self-planted detection proven in CI); MANUAL deploy checks
  (Secure cookie over HTTPS, cron bearer delivery, real-IP behavior,
  `SCREENSHOT_ALLOWLIST_HOSTS` unset) are explicitly deferred to the deploy
  phase.
