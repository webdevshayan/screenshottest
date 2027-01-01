import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/db";
import {
  getDiffForRun,
  getLatestRunForMonitor,
  getMonitorForUser,
  getShareForDiff,
  listHistoryForMonitor,
} from "@/db/queries";
import { isUuidShape } from "@/schemas/monitor";
import { mintStorageUrl } from "@/lib/storage/signing";
import { getAppUrl } from "@/lib/env";
import { serializeHistoryPoint } from "@/lib/history-view";
import { LatestDiff, type DiffPanelSpec } from "@/components/LatestDiff";
import { RunHistory } from "@/components/RunHistory";
import { TrendChart } from "@/components/TrendChart";
import { MonitorActions } from "@/components/MonitorActions";
import { ShareActions } from "@/components/ShareActions";

export const metadata: Metadata = {
  title: "Monitor",
};

// Monitor detail (BUILD_PLAN T25, ARCHITECTURE §2): server component behind
// requireSession (SEC-12), owner-scoped lookups (SEC-04 — foreign id is
// indistinguishable from unknown → notFound()). The diff trio renders through
// FRESH expiring HMAC storage URLs minted per render (≤600 s TTL) — never raw
// storage URLs (I6). The trend chart island mounts here (T26).

export default async function MonitorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requireSession();
  const { id } = await params;
  if (!isUuidShape(id)) {
    notFound();
  }
  const db = await getDb();
  const monitor = await getMonitorForUser(db, id, session.uid);
  if (monitor === null) {
    notFound(); // unknown AND foreign — uniform (no existence leak)
  }

  const lastRun = await getLatestRunForMonitor(db, id, session.uid);
  const lastDiff = lastRun === null ? null : await getDiffForRun(db, lastRun.id);
  // last 50 runs — the trend chart's data window (ARCH §11)
  const history = await listHistoryForMonitor(db, id, session.uid, 50);
  const points = history.map(serializeHistoryPoint);
  // share manager: at most one share per diff (upsert semantics, T27)
  const share = lastDiff === null ? null : await getShareForDiff(db, lastDiff.id);
  // most recent ok run (history is ASC — scan from the end)
  const lastOkRunId = history.findLast((row) => row.runStatus === "ok")?.runId ?? null;

  const baselineUrl = lastDiff !== null ? mintStorageUrl(lastDiff.baselineScreenshotKey) : null;
  const currentUrl =
    lastRun !== null && lastRun.screenshotKey !== null ? mintStorageUrl(lastRun.screenshotKey) : null;
  const overlayUrl =
    lastDiff !== null && lastDiff.diffImageKey !== null ? mintStorageUrl(lastDiff.diffImageKey) : null;

  const panels: [DiffPanelSpec, DiffPanelSpec, DiffPanelSpec] = [
    {
      label: "Baseline",
      url: baselineUrl,
      missingNote: "No baseline screenshot is stored for this monitor yet.",
    },
    {
      label: "Current",
      url: currentUrl,
      missingNote: "No screenshot captured — the latest run did not complete.",
    },
    {
      label: "Diff overlay",
      url: overlayUrl,
      missingNote:
        lastRun !== null && lastRun.status === "ok" && (lastDiff === null || lastDiff.diffPixelRatio === null)
          ? "Baseline captured — the next run will be compared against it."
          : "No overlay — there is no pixel comparison for the latest run.",
    },
  ];

  return (
    <main id="main" className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{monitor.name}</h1>
        <p className="mt-1 text-xs text-neutral-600">{monitor.url}</p>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-xs text-neutral-600">
          <span>
            viewport {monitor.viewportW}×{monitor.viewportH}
          </span>
          <span>schedule {monitor.scheduleCron}</span>
          <span>threshold {monitor.thresholdPct}%</span>
          <span>status {monitor.status}</span>
          <span>
            baseline:{" "}
            {monitor.baselineRunId !== null ? "pinned run" : "auto (latest ok run)"}
          </span>
        </div>
      </div>

      <section className="rounded-lg border border-neutral-200 bg-white p-4">
        <LatestDiff
          runStatus={lastRun?.status ?? null}
          runStartedAt={lastRun !== null ? lastRun.startedAt.toISOString() : null}
          ratio={lastDiff?.diffPixelRatio ?? null}
          thresholdPct={monitor.thresholdPct}
          errorMessage={lastRun?.errorMessage ?? null}
          visionStatus={lastDiff?.visionStatus ?? null}
          visionMd={lastDiff?.visionMd ?? null}
          panels={panels}
        />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Trend</h2>
        <TrendChart points={points} thresholdPct={monitor.thresholdPct} />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Run history</h2>
        <RunHistory rows={history} thresholdPct={monitor.thresholdPct} />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Actions</h2>
        <MonitorActions
          monitorId={monitor.id}
          status={monitor.status}
          baselineRunId={monitor.baselineRunId}
          lastOkRunId={lastOkRunId}
          latestDiffId={lastDiff?.id ?? null}
        />
        <p className="text-xs text-neutral-600">
          Run-now quota: 6 per hour per monitor. Pinning a baseline compares
          every future run against that capture until you unpin it.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Share link</h2>
        {lastDiff !== null && share !== null ? (
          <ShareActions
            slug={share.slug}
            url={`${getAppUrl()}/d/${share.slug}`}
          />
        ) : (
          <p className="text-xs text-neutral-600">
            No share link yet — use the Share action above to publish the
            latest diff to an unguessable public URL.
          </p>
        )}
      </section>
    </main>
  );
}
