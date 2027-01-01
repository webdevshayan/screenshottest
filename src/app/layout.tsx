import type { Metadata } from "next";
import { getMetadataOrigin } from "@/lib/env";
import "./globals.css";

// Root metadata (T29 SEO pass): title template + OG/Twitter basics. Pages add
// their own canonicals; app pages (dashboard, monitor, share) override with
// noindex or inherit private-appropriate titles. metadataBase uses the
// build-time-safe accessor (never throws without NEXT_PUBLIC_APP_URL — CI
// builds stay green; real deploys set the var).
export const metadata: Metadata = {
  metadataBase: new URL(getMetadataOrigin()),
  title: {
    default: "ScreenshotTest.ai — visual regression monitoring",
    template: "%s · ScreenshotTest.ai",
  },
  description:
    "Scheduled full-page screenshots with pixel + AI vision diffs. Alerts when something visually breaks.",
  openGraph: {
    type: "website",
    siteName: "ScreenshotTest.ai",
  },
  twitter: {
    card: "summary",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-neutral-50 text-neutral-900 antialiased">
        {children}
      </body>
    </html>
  );
}
