# ScreenshotTest.ai

Scheduled full-page screenshots with pixel + AI vision diffs. Alerts when
something visually breaks — with the changed regions highlighted and a
plain-language vision summary.

**v0.1.0** — the full BUILD_PLAN (T01–T34) is implemented: auth + owner-scoped
monitor CRUD, SSRF-gated capture (Playwright local + `@sparticuz/chromium`
serverless), libsql/Blob storage with expiring HMAC-served private images,
pixel diff + region clustering, a vision provider chain (OpenAI / OpenRouter /
Gemini with a deterministic pixel-only fallback), email + webhook alerts with
dedup and caps, history + trend chart, unguessable public share links, a
static pricing page, and the full SEC-01..SEC-14 guard automation.

## Quickstart (zero secrets required)

Dev/test defaults exist for every required var — no env file is needed:

```bash
npm ci
npm run dev          # http://localhost:3000
```

- Operator password (dev default): `dev-operator-password` → sign in at `/login`
- DB: a local libsql file at `.data/local.db` (gitignored)
- Vision/alerts: unconfigured → the deterministic pixel-only path and the
  `missing-config` email channel (never throws)
- `npm test` runs the whole suite network-free (msw strict, FakeLauncher, no
  browser binaries)

## Commands

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev / production build / serve |
| `npm run lint` / `typecheck` / `test` | quality gates (617 tests, 50 files) |
| `npm run test:e2e` | **local-only** full-loop smoke with real Chromium (`~/.cache/ms-playwright`, no download); never run in CI |
| `npm run check:no-danger` | zero `dangerouslySetInnerHTML` sinks |
| `npm run check:tokens` (+ `:selftest`) | secret single-read allowlist + token-shape scan of build output |
| `npm run check:bundle` | client bundle budget (500 KB) + TrendChart island (5 KB) |
| `npm run db:check:drift` | bootstrap DDL ≡ drizzle migrations |
| `npm run sec:check` (+ `sec:selftest`) | the full SEC-01..SEC-14 static census, self-planted |

CI (`.github/workflows/ci.yml`, Node 22) runs lint → typecheck → tests →
build → `npm audit --omit=dev --audit-level=high` → every guard above. No
secrets, no browsers, no network egress.

## Environment matrix (DATA_MODEL §6)

| Env var | Required | Notes |
|---|---|---|
| `ADMIN_PASSWORD` | prod | bcrypt-hashed at boot; dev default `dev-operator-password` |
| `SESSION_SECRET` | prod | ≥32 chars; also derives the storage HMAC key (`st-storage-v1`) |
| `CRON_SECRET` | prod | Vercel cron bearer gate |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | prod | real DB; absent → `LOCAL_DB_PATH` file DB |
| `LOCAL_DB_PATH` | dev/test | `file:`-scheme (or `:memory:`) |
| `BLOB_READ_WRITE_TOKEN` | optional | presence selects the Blob driver over the libsql driver |
| `OPENAI_API_KEY` / `OPENROUTER_API_KEY` / `GEMINI_API_KEY` | optional | vision chain, tried in order; pixel-only fallback otherwise |
| `OPENROUTER_MODEL` / `GEMINI_MODEL` | optional | model overrides (defaults pinned in code) |
| `RESEND_API_KEY` + `ALERT_FROM_EMAIL` + `OPERATOR_ALERT_EMAIL` | optional | email channel (all three together) |
| `ALERT_WEBHOOK_URL` | optional | webhook channel; SSRF-validated at fetch time |
| `SCREENSHOT_ALLOWLIST_HOSTS` | **dev/test ONLY** | fixture escape hatch — MUST be unset in production |
| `NEXT_PUBLIC_APP_URL` | prod | public origin for share/alert links |
| `CRON_WALL_BUDGET_S`, `CRON_MAX_MONITORS` | optional | defaults 280 s / 10 monitors |
| `LAUNCHER` | optional | `local` \| `serverless` (auto-detect otherwise) |

See `.env.production.example` for the deploy-shaped template (values are
placeholders — provisioning is the deploy phase's job, below).

## Deploy flow (Vercel)

1. **Database — orchestrator-owned provisioning:** create the Turso database
   and an auth token; set `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`. The
   schema self-bootstraps (`CREATE TABLE IF NOT EXISTS`, idempotent,
   single-flight) on first request — no migration job to run.
2. **Env vars** (Project → Settings → Environment Variables): the `prod`
   rows of the matrix above, from `.env.production.example`. Verify
   `SCREENSHOT_ALLOWLIST_HOSTS` is **NOT** set (SEC-13 release-gate item —
   the static census bans it from committed config files; the live check is
   the deploy phase's).
3. **Cron:** `vercel.json` registers two daily invocations of
   `/api/cron/run` (`0 3 * * *`, `0 15 * * *`); Vercel sends the bearer
   header automatically once `CRON_SECRET` is set. Confirm with one real
   invocation log line (no secret values logged) — SEC-12 manual item.
4. **Storage:** set `BLOB_READ_WRITE_TOKEN` only if you want Vercel Blob;
   without it the app serves screenshot bytes from the DB through the same
   expiring HMAC route (privately, `Cache-Control: private, no-store`).
5. **Headers/cookies:** `next.config.ts` sets `X-Frame-Options: DENY`,
   `X-Content-Type-Options: nosniff`, `Referrer-Policy:
   strict-origin-when-cross-origin` on all responses (runtime-proven by the
   E2E smoke). Re-check `Secure` cookie flags + real client IPs over HTTPS
   post-deploy (SEC-05/SEC-13 manual items).
6. **Optional keys:** add `RESEND_API_KEY`/provider keys when available; the
   channels gate themselves (`missing-config`) and never fail the run.

Release-gate summary: CI green · `npm run sec:check` + selftests green ·
`npm run test:e2e` recorded locally (real Chromium, full loop incl. security
headers and hostile-page containment) · MANUAL deploy checks listed in
`docs/screenshottest/SECURITY.md` (Release Gate Status) are owned by the
deploy phase.

## Honest limitations (match shipped behavior)

| Limitation | Reality |
|---|---|
| Cron granularity | Hobby plan = the two daily passes (`0 3`, `0 15` UTC); a monitor whose window was missed is picked up by the recovery pass — that is 2×/day max, by design and stated on `/pricing` |
| Auth | single-operator password auth; one operator row; no sessions table, no multi-user (D2 — DB-backed sessions arrive with real multi-user auth) |
| Billing | no Stripe in v1 (D3): `/pricing` is static; billing is operator-managed while in beta |
| Monitor URL edits | URLs are immutable after create (only creation runs the SSRF gate); delete + re-add to change a URL |
| Email/runtime verifications | Resend + vision providers are msw-verified; live-surface verification is deferred to deploy (channels fail safe meanwhile) |
| Alert retries | no retry queue (documented; dedup makes tomorrow's cron re-entry safe) |
| Retention | none in MVP — append-only; indexes exist for a future sweep (D10) |
| Serverless browser | `@sparticuz/chromium` cold start + bundle size on real Vercel is a deferred deploy check (chromium-min fallback documented) |
| Subresource DNS-rebinding TOCTOU | top-level host pinned by resolver rules; full IP-pinning of subresources is future hardening (ARCH §5.3 residual risk) |

## Security posture

`docs/screenshottest/SECURITY.md` is the enforceable checklist: SSRF
blocklist + redirect-chain validation on every user-influenced URL; Chromium
containment (DNS pinning + per-request gate + pre-flight probe); private
screenshots only through ≤600 s HMAC URLs; owner-scoped queries everywhere
(IDOR matrix tested); fail-closed rate limiting per ARCH §13; secret
single-read allowlist; the `sec:check` census automates SEC-01..SEC-14 with a
planted-violation selftest.
