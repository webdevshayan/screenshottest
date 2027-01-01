"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";

// Monitor action buttons island (client). Each action fetches its API route
// then router.refresh(); buttons disable while their action is pending;
// delete asks for confirmation; errors render inline (no alert()).

export interface MonitorActionsProps {
  monitorId: string;
  status: "active" | "paused";
  baselineRunId: string | null;
  lastOkRunId: string | null;
  latestDiffId: string | null;
}

type Action = "run" | "pause" | "resume" | "baseline" | "unpin" | "share" | "delete";

export function MonitorActions({
  monitorId,
  status,
  baselineRunId,
  lastOkRunId,
  latestDiffId,
}: MonitorActionsProps) {
  const router = useRouter();
  const [pendingAction, setPendingAction] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function perform(action: Action, request: () => Promise<Response>): Promise<void> {
    if (pendingAction !== null) return;
    setPendingAction(action);
    setError(null);
    try {
      const res = await request();
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        setError(body?.error?.message ?? "Action failed. Please try again.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setPendingAction(null);
    }
  }

  const disabled = pendingAction !== null;

  return (
    <div className="flex flex-wrap items-center gap-2" aria-label={`Actions for monitor ${monitorId}`}>
      <Button
        variant="secondary"
        disabled={disabled}
        onClick={() =>
          perform("run", () =>
            fetch(`/api/monitors/${monitorId}/run`, { method: "POST", headers: { "content-type": "application/json" } }),
          )
        }
      >
        {pendingAction === "run" ? "Running…" : "Run now"}
      </Button>

      {status === "active" ? (
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() =>
            perform("pause", () =>
              fetch(`/api/monitors/${monitorId}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ status: "paused" }),
              }),
            )
          }
        >
          {pendingAction === "pause" ? "Pausing…" : "Pause"}
        </Button>
      ) : (
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() =>
            perform("resume", () =>
              fetch(`/api/monitors/${monitorId}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ status: "active" }),
              }),
            )
          }
        >
          {pendingAction === "resume" ? "Resuming…" : "Resume"}
        </Button>
      )}

      {baselineRunId !== null ? (
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() =>
            perform("unpin", () =>
              fetch(`/api/monitors/${monitorId}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ baselineRunId: null }),
              }),
            )
          }
        >
          {pendingAction === "unpin" ? "Unpinning…" : "Unpin baseline"}
        </Button>
      ) : (
        <Button
          variant="secondary"
          disabled={disabled || lastOkRunId === null}
          title={lastOkRunId === null ? "No successful run yet — run the monitor first" : "Pin the latest successful run as the diff baseline"}
          onClick={() =>
            perform("baseline", () =>
              fetch(`/api/monitors/${monitorId}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ baselineRunId: lastOkRunId }),
              }),
            )
          }
        >
          {pendingAction === "baseline" ? "Pinning…" : "Set baseline"}
        </Button>
      )}

      <Button
        variant="secondary"
        disabled={disabled || latestDiffId === null}
        title={latestDiffId === null ? "No diff yet — run the monitor first" : "Create a public share link for the latest diff"}
        onClick={() =>
          perform("share", () =>
            fetch("/api/shares", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ diffId: latestDiffId }),
            }),
          )
        }
      >
        {pendingAction === "share" ? "Sharing…" : "Share"}
      </Button>

      <Button
        variant="danger"
        disabled={disabled}
        onClick={() => {
          // confirm() keeps the delete deliberate; the action itself is a
          // plain fetch + refresh (cascades run in the DB layer)
          if (globalThis.confirm("Delete this monitor and all of its runs?")) {
            void perform("delete", () =>
              fetch(`/api/monitors/${monitorId}`, { method: "DELETE" }),
            );
          }
        }}
      >
        {pendingAction === "delete" ? "Deleting…" : "Delete"}
      </Button>

      {error !== null ? (
        <p role="alert" className="w-full text-xs text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
