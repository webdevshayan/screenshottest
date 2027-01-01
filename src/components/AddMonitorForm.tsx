"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MonitorCreateSchema } from "@/schemas/monitor";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";

// Add-monitor form island (client). Zod errors surface INLINE per field —
// never alert(). Submit → POST /api/monitors → router.refresh().

const VIEWPORT_PRESETS = [
  { id: "1280x720", label: "Desktop 1280×720", w: 1280, h: 720 },
  { id: "375x812", label: "Mobile 375×812", w: 375, h: 812 },
  { id: "768x1024", label: "Tablet 768×1024", w: 768, h: 1024 },
] as const;

const SCHEDULE_PRESETS = [
  { id: "daily", label: "Daily (03:00 UTC)", cron: "0 3 * * *" },
  { id: "every-6-hours", label: "Every 6 hours", cron: "0 */6 * * *" },
  { id: "every-12-hours", label: "Every 12 hours", cron: "0 */12 * * *" },
  { id: "advanced", label: "Advanced (custom cron)" },
] as const;

export function AddMonitorForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [viewportPreset, setViewportPreset] = useState<(typeof VIEWPORT_PRESETS)[number]["id"] | "custom">("1280x720");
  const [customW, setCustomW] = useState("1280");
  const [customH, setCustomH] = useState("720");
  const [schedulePreset, setSchedulePreset] = useState<(typeof SCHEDULE_PRESETS)[number]["id"]>("daily");
  const [advancedCron, setAdvancedCron] = useState("");
  const [threshold, setThreshold] = useState("2");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function resolveViewport(): { viewportW: number; viewportH: number } {
    if (viewportPreset === "custom") {
      return { viewportW: Number(customW), viewportH: Number(customH) };
    }
    const preset = VIEWPORT_PRESETS.find((p) => p.id === viewportPreset);
    return { viewportW: preset?.w ?? 1280, viewportH: preset?.h ?? 720 };
  }

  function resolveCron(): string {
    if (schedulePreset === "advanced") {
      return advancedCron.trim().toLowerCase() === "daily" ? "0 3 * * *" : advancedCron.trim();
    }
    const preset = SCHEDULE_PRESETS.find((p) => p.id === schedulePreset);
    return preset && "cron" in preset ? preset.cron : "0 3 * * *";
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setFieldErrors({});

    const candidate = {
      url: url.trim(),
      ...(name.trim().length > 0 ? { name: name.trim() } : {}),
      ...resolveViewport(),
      scheduleCron: resolveCron(),
      thresholdPct: Number(threshold),
    };
    const parsed = MonitorCreateSchema.safeParse(candidate);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.map(String).join(".") || "form";
        if (!(key in errors)) errors[key] = issue.message;
      }
      setFieldErrors(errors);
      return;
    }

    setPending(true);
    try {
      const res = await fetch("/api/monitors", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (res.status === 201) {
        setUrl("");
        setName("");
        setAdvancedCron("");
        setThreshold("2");
        setFieldErrors({});
        router.refresh();
        return;
      }
      const body = (await res.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setSubmitError(
        body?.error?.message ??
          (res.status === 429
            ? "Creation limit reached — try again later."
            : "Could not create the monitor. Check the values and retry."),
      );
    } catch {
      setSubmitError("Network error. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-white p-4" aria-label="Add monitor">
      <div className="flex flex-col gap-1">
        <label htmlFor="monitor-url" className="text-sm font-medium">
          Site URL
        </label>
        <Input
          id="monitor-url"
          name="url"
          type="text"
          inputMode="url"
          placeholder="https://example.com"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={pending}
          aria-invalid={fieldErrors["url"] !== undefined}
          aria-describedby={fieldErrors["url"] !== undefined ? "monitor-url-error" : undefined}
        />
        {fieldErrors["url"] !== undefined ? (
          <p id="monitor-url-error" role="alert" className="text-xs text-red-700">
            {fieldErrors["url"]}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="monitor-name" className="text-sm font-medium">
          Name (optional — defaults to the hostname)
        </label>
        <Input
          id="monitor-name"
          name="name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={pending}
          aria-invalid={fieldErrors["name"] !== undefined}
          aria-describedby={fieldErrors["name"] !== undefined ? "monitor-name-error" : undefined}
        />
        {fieldErrors["name"] !== undefined ? (
          <p id="monitor-name-error" role="alert" className="text-xs text-red-700">
            {fieldErrors["name"]}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="monitor-viewport" className="text-sm font-medium">
          Viewport
        </label>
        <Select
          id="monitor-viewport"
          value={viewportPreset}
          onChange={(e) => setViewportPreset(e.target.value as typeof viewportPreset)}
          disabled={pending}
        >
          {VIEWPORT_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          <option value="custom">Custom…</option>
        </Select>
        {viewportPreset === "custom" ? (
          <div className="flex gap-2">
            <Input
              aria-label="Custom viewport width"
              type="number"
              min={320}
              max={3840}
              value={customW}
              onChange={(e) => setCustomW(e.target.value)}
              disabled={pending}
            />
            <Input
              aria-label="Custom viewport height"
              type="number"
              min={320}
              max={3840}
              value={customH}
              onChange={(e) => setCustomH(e.target.value)}
              disabled={pending}
            />
          </div>
        ) : null}
        {fieldErrors["viewportW"] !== undefined || fieldErrors["viewportH"] !== undefined ? (
          <p id="monitor-viewport-error" role="alert" className="text-xs text-red-700">
            {fieldErrors["viewportW"] ?? fieldErrors["viewportH"]}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="monitor-schedule" className="text-sm font-medium">
          Schedule
        </label>
        <Select
          id="monitor-schedule"
          value={schedulePreset}
          onChange={(e) => setSchedulePreset(e.target.value as typeof schedulePreset)}
          disabled={pending}
        >
          {SCHEDULE_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
        {schedulePreset === "advanced" ? (
          <>
            <Input
              id="monitor-cron"
              aria-label="Custom cron expression"
              aria-describedby="monitor-cron-help"
              placeholder="0 3 * * *"
              value={advancedCron}
              onChange={(e) => setAdvancedCron(e.target.value)}
              disabled={pending}
            />
            <p id="monitor-cron-help" className="text-xs text-neutral-500">
              Restricted 5-field cron: minute hour day-of-month month day-of-week.
            </p>
          </>
        ) : null}
        {fieldErrors["scheduleCron"] !== undefined ? (
          <p id="monitor-schedule-error" role="alert" className="text-xs text-red-700">
            {fieldErrors["scheduleCron"]}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="monitor-threshold" className="text-sm font-medium">
          Alert threshold: {threshold}%
        </label>
        <input
          id="monitor-threshold"
          name="thresholdPct"
          type="range"
          min={0.1}
          max={100}
          step={0.1}
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
          disabled={pending}
          aria-describedby={
            fieldErrors["thresholdPct"] !== undefined ? "monitor-threshold-error" : undefined
          }
        />
        {fieldErrors["thresholdPct"] !== undefined ? (
          <p id="monitor-threshold-error" role="alert" className="text-xs text-red-700">
            {fieldErrors["thresholdPct"]}
          </p>
        ) : null}
      </div>

      {submitError !== null ? (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {submitError}
        </p>
      ) : null}

      <Button type="submit" disabled={pending}>
        {pending ? "Adding…" : "Add monitor"}
      </Button>
    </form>
  );
}
