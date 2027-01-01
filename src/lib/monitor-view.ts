import type { Monitor } from "@/db/queries";

// JSON view for monitors — camelCase, ISO timestamps, no internal columns.
export interface MonitorView {
  id: string;
  name: string;
  url: string;
  viewportW: number;
  viewportH: number;
  scheduleCron: string;
  thresholdPct: number;
  status: "active" | "paused";
  baselineRunId: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function serializeMonitor(m: Monitor): MonitorView {
  return {
    id: m.id,
    name: m.name,
    url: m.url,
    viewportW: m.viewportW,
    viewportH: m.viewportH,
    scheduleCron: m.scheduleCron,
    thresholdPct: m.thresholdPct,
    status: m.status,
    baselineRunId: m.baselineRunId,
    lastRunAt: m.lastRunAt === null ? null : m.lastRunAt.toISOString(),
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}
