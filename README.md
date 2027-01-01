# screenshottest

ScreenshotTest.ai — scheduled full-page screenshots with pixel + AI vision
diffs; alerts when something visually breaks.

## Status

Scaffold phase (BUILD_PLAN T01). Next.js 15 App Router, TypeScript strict,
Tailwind 4, Vercel cron config. See `docs/screenshottest/BUILD_PLAN.md` for
the phased build plan (lives outside this repo during iteration 1).

## Commands

- `npm run dev` — local dev server
- `npm run build` — production build
- `npm run lint` / `npm run typecheck` / `npm test` — quality gates
- `npm test` — vitest (unit / integration / components; network-free via msw)

## Honest limitations

Documented fully at release (T34). Headlines: Hobby cron = two daily checks;
single-operator password auth; local dev DB is a libsql file under `.data/`.
