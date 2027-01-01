import { z } from "zod";

// region_report_json contract (DATA_MODEL §3) — parsed on read (render /
// vision-prompt assembly); a row that fails parse is treated as absent, never
// trusted blindly. Written only by src/lib/diff/regions.ts (validated at
// build time too — the contract holds in both directions).

export const RegionSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
  changedPx: z.number().int().positive(),
  positionHint: z.enum([
    "top-left", "top-center", "top-right", "middle-left", "center", "middle-right",
    "bottom-left", "bottom-center", "bottom-right", "full-page",
  ]),
});
export const RegionReportSchema = z.object({
  canvas: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  pageHeightChangedPx: z.number().int(),
  clusters: z.array(RegionSchema).max(5),
});

export type Region = z.infer<typeof RegionSchema>;
export type RegionReport = z.infer<typeof RegionReportSchema>;

/** Parse untrusted stored JSON (DATA_MODEL §3: fail → treated as absent). */
export function parseRegionReport(value: unknown): RegionReport | null {
  const parsed = RegionReportSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
