import type { Metadata } from "next";
import { requireSession } from "@/lib/session";
import { getDb } from "@/db";
import { getDashboardRows } from "@/db/queries";
import { AddMonitorForm } from "@/components/AddMonitorForm";
import { MonitorList, type DashboardRow } from "@/components/MonitorList";

export const metadata: Metadata = {
  title: "Dashboard",
};

export default async function DashboardPage() {
  // server-side session gate (SEC-12) — no middleware by design
  const session = await requireSession();
  const db = await getDb();
  const data = await getDashboardRows(db, session.uid);

  const rows: DashboardRow[] = data.map(({ monitor, lastRun, lastDiff }) => ({
    monitor: {
      id: monitor.id,
      name: monitor.name,
      url: monitor.url,
      viewportW: monitor.viewportW,
      viewportH: monitor.viewportH,
      scheduleCron: monitor.scheduleCron,
      thresholdPct: monitor.thresholdPct,
      status: monitor.status,
      baselineRunId: monitor.baselineRunId,
    },
    lastRun:
      lastRun === null
        ? null
        : {
            id: lastRun.id,
            status: lastRun.status,
            startedAt: lastRun.startedAt.toISOString(),
            screenshotKey: lastRun.screenshotKey,
            errorMessage: lastRun.errorMessage,
          },
    lastDiff:
      lastDiff === null
        ? null
        : { id: lastDiff.id, diffPixelRatio: lastDiff.diffPixelRatio },
  }));

  return (
    <main id="main" className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Monitors</h1>
        <p className="mt-1 text-sm text-neutral-600">
          Scheduled screenshots, pixel + vision diffs, alerts on visual breaks.
          Run-now quota: 6 per hour per monitor.
        </p>
      </div>
      <AddMonitorForm />
      <MonitorList rows={rows} />
    </main>
  );
}
