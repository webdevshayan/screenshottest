import type { Metadata } from "next";
import Link from "next/link";

// Landing page (T29): static marketing content only — no DB reads, SSG.
export const metadata: Metadata = {
  description:
    "Scheduled full-page screenshots with pixel + AI vision diffs. Alerts when something visually breaks. $19/mo for up to 20 monitors.",
  alternates: { canonical: "/" },
  openGraph: {
    title: "ScreenshotTest.ai — know the moment your site's visuals break",
    description:
      "Scheduled full-page screenshots with pixel + AI vision diffs, email/webhook alerts, and public share links. $19/mo for up to 20 monitors.",
    url: "/",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "ScreenshotTest.ai — visual regression monitoring",
    description:
      "Scheduled screenshots with pixel + AI vision diffs. Alerts when something visually breaks.",
  },
};

const STEPS = [
  {
    title: "Add your site",
    body: "Give a URL, a viewport preset, and a schedule. The first capture becomes the baseline.",
  },
  {
    title: "Scheduled pixel + vision diffs",
    body: "Each scheduled capture is compared against the baseline — pixel ratio, changed-region map, and an AI vision summary when a provider key is configured.",
  },
  {
    title: "Alerts and share links",
    body: "Email or webhook alerts when a diff crosses your threshold, with an unguessable public link to show the exact break.",
  },
] as const;

export default function HomePage() {
  return (
    <main id="main" className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-10 px-6 py-16">
      <section className="flex flex-col items-center gap-5 text-center">
        <h1 className="text-4xl font-semibold tracking-tight">
          Know the moment your site&apos;s visuals break
        </h1>
        <p className="max-w-xl text-lg text-neutral-700">
          ScreenshotTest.ai captures your pages on a schedule, diffs every run
          against the baseline, and alerts you — with the changed regions
          highlighted and a plain-language vision summary.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/login"
            className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
          >
            Sign in
          </Link>
          <Link
            href="/pricing"
            className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-100"
          >
            See pricing
          </Link>
        </div>
        <p className="text-xs text-neutral-600">
          Beta — single-operator preview, operator-managed billing.
        </p>
      </section>

      <section aria-labelledby="how-it-works" className="flex flex-col gap-4">
        <h2 id="how-it-works" className="text-xl font-semibold tracking-tight">
          How it works
        </h2>
        <ol className="flex flex-col gap-3 sm:flex-row">
          {STEPS.map((step, i) => (
            <li
              key={step.title}
              className="flex-1 rounded-lg border border-neutral-200 bg-white p-4"
            >
              <p className="text-xs font-semibold uppercase tracking-wide text-neutral-600">
                Step {i + 1}
              </p>
              <p className="mt-1 text-sm font-semibold">{step.title}</p>
              <p className="mt-1 text-sm text-neutral-700">{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="rounded-lg border border-dashed border-neutral-300 bg-white p-4 text-sm text-neutral-700">
        Honest limits of the current plan: checks run up to 2×/day (the daily
        cron plus a recovery pass), access is a single operator password, and
        billing is operator-managed while in beta. See{" "}
        <Link href="/pricing" className="underline">
          pricing
        </Link>{" "}
        for what is included.
      </section>
    </main>
  );
}
