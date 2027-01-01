import { getSecrets } from "@/lib/secrets";
import { jsonError, jsonOk } from "@/lib/http";
import { isAuthorizedCronRequest, runCronPipeline } from "@/lib/cron/pipeline";

// Cron route (ARCHITECTURE §4.1, SEC-12): timing-safe bearer gate, then the
// pipeline body (src/lib/cron/pipeline.ts). Two daily Vercel crons hit this
// route (vercel.json: 03:00 primary, 15:00 recovery — D9). maxDuration 300
// covers the 280 s wall budget.

export const maxDuration = 300;

export async function GET(request: Request): Promise<Response> {
  let cronSecret: string;
  try {
    cronSecret = getSecrets().cronSecret;
  } catch {
    return jsonError("unavailable", "secrets unavailable", 503);
  }
  if (!isAuthorizedCronRequest(request, cronSecret)) {
    // uniform 401 — no work performed, no existence leaks (SEC-12)
    return jsonError("unauthorized", "missing or invalid cron bearer");
  }

  try {
    const summary = await runCronPipeline();
    return jsonOk(summary);
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}
