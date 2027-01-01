import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "ScreenshotTest.ai",
    template: "%s · ScreenshotTest.ai",
  },
  description:
    "Scheduled full-page screenshots with pixel + AI vision diffs. Alerts when something visually breaks.",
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
