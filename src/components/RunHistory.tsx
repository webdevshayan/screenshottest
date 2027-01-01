import { statusTone, Badge } from "@/components/ui/Badge";
import type { HistoryRow } from "@/db/queries";

// RunHistory (ARCHITECTURE §3 <RunHistory>, BUILD_PLAN T25): server-rendered
// table of recent runs — date · status · http · ratio · alert badge. Renders
// exactly the owner-scoped rows the page assembled (foreign rows can never
// appear here).

const DATE_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  dateStyle: "medium",
  timeStyle: "short",
});

export function RunHistory({ rows, thresholdPct }: { rows: HistoryRow[]; thresholdPct: number }) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-neutral-600">
        No runs recorded yet — the table fills in after the first capture.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <caption className="sr-only">Run history — most recent runs</caption>
        <thead>
          <tr className="border-b border-neutral-200 text-neutral-600">
            <th scope="col" className="py-2 pr-4 font-medium">Started (UTC)</th>
            <th scope="col" className="py-2 pr-4 font-medium">Status</th>
            <th scope="col" className="py-2 pr-4 font-medium">HTTP</th>
            <th scope="col" className="py-2 pr-4 font-medium">Diff ratio</th>
            <th scope="col" className="py-2 pr-4 font-medium">Alert</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.runId} className="border-b border-neutral-100">
              <td className="py-2 pr-4 text-neutral-700">{DATE_FMT.format(row.startedAt)}</td>
              <td className="py-2 pr-4">
                <Badge tone={statusTone(row.runStatus)}>{row.runStatus}</Badge>
              </td>
              <td className="py-2 pr-4 text-neutral-700">
                {row.httpStatus === null ? "—" : row.httpStatus}
              </td>
              <td className="py-2 pr-4">
                {row.diffRatio === null ? (
                  <span className="text-neutral-500">—</span>
                ) : (
                  <span className={row.diffRatio > thresholdPct ? "text-red-700 font-medium" : "text-neutral-800"}>
                    {row.diffRatio.toFixed(2)}%
                  </span>
                )}
              </td>
              <td className="py-2 pr-4">
                {row.alertedAt !== null ? (
                  <Badge tone="warn">alerted</Badge>
                ) : (
                  <span className="text-neutral-500">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
