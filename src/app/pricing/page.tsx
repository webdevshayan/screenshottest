import type { Metadata } from "next";
import Link from "next/link";

// Pricing page (T29, ARCHITECTURE §12): single static card — $19/mo per up to
// 20 monitors. No Stripe in v1 (D3): billing is operator-managed while in
// beta, stated plainly in the honesty strip. Copy is data-const (no DB reads)
// so the page stays SSG. The CTA is /login (operator access) plus a
// request-access mailto.

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "$19/mo for up to 20 monitors — daily pixel + AI vision diffs, email/webhook alerts, history and trend, public share links.",
  alternates: { canonical: "/pricing" },
  openGraph: {
    title: "Pricing · ScreenshotTest.ai",
    description:
      "$19/mo for up to 20 monitors — daily checks, pixel + AI vision diffs, alerts, history, share links.",
    url: "/pricing",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "Pricing · ScreenshotTest.ai",
    description: "$19/mo for up to 20 monitors.",
  },
};

const FEATURES = [
  "Up to 20 monitored pages",
  "Scheduled captures with pixel diffs and changed-region reports",
  "AI vision summaries of what changed (optional provider key)",
  "Email + webhook alerts with a 6-hour dedup window",
  "Run history, trend chart, and baseline pinning",
  "Unguessable public share links for any diff",
] as const;

const REQUEST_ACCESS_MAILTO =
  "mailto:webdevshayan@gmail.com?subject=ScreenshotTest.ai%20access%20request";

export default function PricingPage() {
  return (
    <main id="main" className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-8 px-6 py-16">
      <section className="flex flex-col items-center gap-4 text-center">
        <h1 className="text-3xl font-semibold tracking-tight">Pricing</h1>
        <p className="max-w-xl text-sm text-neutral-700">
          One plan, priced for a single operator who needs to know when their
          sites visually break.
        </p>
      </section>

      <section
        aria-labelledby="plan-card"
        className="mx-auto w-full max-w-md rounded-lg border border-neutral-200 bg-white p-6"
      >
        <h2 id="plan-card" className="text-xl font-semibold tracking-tight">
          Operator plan
        </h2>
        <p className="mt-3 flex items-baseline gap-1">
          <span className="text-4xl font-semibold tracking-tight">$19</span>
          <span className="text-sm text-neutral-700">/ month</span>
        </p>
        <p className="mt-1 text-sm font-medium text-neutral-900">
          up to 20 monitors included
        </p>

        <ul className="mt-5 flex flex-col gap-2">
          {FEATURES.map((feature) => (
            <li key={feature} className="flex gap-2 text-sm text-neutral-800">
              <span aria-hidden="true" className="font-semibold text-neutral-900">
                ✓
              </span>
              {feature}
            </li>
          ))}
        </ul>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Link
            href="/login"
            className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
          >
            Sign in
          </Link>
          <a
            href={REQUEST_ACCESS_MAILTO}
            className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-100"
          >
            Request access
          </a>
        </div>
      </section>

      <p className="mx-auto w-full max-w-md rounded-md border border-dashed border-neutral-300 bg-neutral-50 px-4 py-3 text-center text-xs text-neutral-700">
        Beta: billing is operator-managed — there is no self-serve checkout yet.
        Cron checks run up to 2×/day on the current plan (the daily pass plus a
        recovery pass).
      </p>
    </main>
  );
}
