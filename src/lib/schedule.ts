import { parseScheduleInput, type RestrictedCron } from "@/schemas/schedule-input";

// Schedule engine (ARCHITECTURE §4.3): restricted 5-field cron — the grammar
// itself is single-sourced in src/schemas/schedule-input.ts (DEV-8, T31's
// single-source import check); this module resolves field value lists and
// computes fire times.
//
// nextFires yields fire times t with `after < t <= before` (bounded day
// iteration, 400 day-steps). The half-open (after, before] window is what
// makes the recovery pass honest: a monitor that ran AT 03:00:00 is not due
// again at 15:00 for `0 3 * * *` (the 03:00 fire is excluded — T16
// recovery-pass acceptance), while a fire at exactly `before` (now) still
// counts — the 15:00 pass runs `0 15 * * *` monitors. All math is UTC
// (DST-free by construction).
//
// POSIX dom/dow semantics: when BOTH fields are restricted (not `*`), a day
// matches if EITHER matches; otherwise both must match.

export const MAX_DAY_STEPS = 400;

type FieldList = readonly number[];

function rangeList(from: number, to: number): number[] {
  const out: number[] = [];
  for (let v = from; v <= to; v += 1) {
    out.push(v);
  }
  return out;
}

function expandField(field: readonly [string, number, number]): number[] {
  const [raw, min, max] = field;
  if (raw === "*") {
    return rangeList(min, max);
  }
  if (raw.includes("/")) {
    const parts = raw.split("/");
    const rangePart = parts[0];
    const stepPart = parts[1];
    if (rangePart === undefined || stepPart === undefined) {
      return [];
    }
    const step = Number(stepPart);
    if (!Number.isInteger(step) || step < 1) {
      return [];
    }
    const [a, b] = rangePart === "*" ? [min, max] : (rangePart.split("-").map(Number) as [number, number]);
    const out: number[] = [];
    for (let v = a; v <= b; v += step) {
      out.push(v);
    }
    return out;
  }
  if (raw.includes("-")) {
    const [a, b] = raw.split("-").map(Number) as [number, number];
    return rangeList(a, b);
  }
  return [Number(raw)];
}

interface ParsedFields {
  minutes: FieldList;
  hours: FieldList;
  doms: FieldList;
  months: FieldList;
  dows: FieldList;
  domRestricted: boolean;
  dowRestricted: boolean;
}

function resolveFields(cron: RestrictedCron): ParsedFields {
  const [minute, hour, dom, month, dow] = cron.fields;
  const dowValues = new Set<number>();
  for (const v of expandField(dow!)) {
    dowValues.add(v === 7 ? 0 : v); // 7 == Sunday (normalized at parse)
  }
  return {
    minutes: expandField(minute!),
    hours: expandField(hour!),
    doms: expandField(dom!),
    months: expandField(month!),
    dows: [...dowValues],
    domRestricted: dom![0] !== "*",
    dowRestricted: dow![0] !== "*",
  };
}

function dayMatches(fields: ParsedFields, day: Date): boolean {
  if (!fields.months.includes(day.getUTCMonth() + 1)) {
    return false;
  }
  const dom = day.getUTCDate();
  const dow = day.getUTCDay();
  const domOk = fields.doms.includes(dom);
  const dowOk = fields.dows.includes(dow);
  if (fields.domRestricted && fields.dowRestricted) {
    return domOk || dowOk; // POSIX: both restricted → OR
  }
  if (fields.domRestricted) {
    return domOk;
  }
  if (fields.dowRestricted) {
    return dowOk;
  }
  return true;
}

/**
 * Fire times of `cron` in (after, before], ascending. A cron string outside
 * the grammar yields [] (never throws — corrupt rows are simply not due).
 * Bounded: at most MAX_DAY_STEPS day-steps (an impossible expression like
 * `0 2 31 2 *` terminates empty).
 */
export function nextFires(
  cron: string | RestrictedCron,
  after: Date,
  before: Date,
  maxDaySteps: number = MAX_DAY_STEPS,
): Date[] {
  const parsed = typeof cron === "string" ? parseScheduleInput(cron) : cron;
  if (parsed === null) {
    return [];
  }
  const fields = resolveFields(parsed);
  const fires: Date[] = [];
  if (fields.minutes.length === 0 || fields.hours.length === 0) {
    return fires;
  }

  // walk days from the day containing `after`
  const day = new Date(
    Date.UTC(
      after.getUTCFullYear(),
      after.getUTCMonth(),
      after.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
  for (let step = 0; step < maxDaySteps; step += 1) {
    if (day.getTime() > before.getTime()) {
      break; // every later fire is past the window
    }
    if (dayMatches(fields, day)) {
      for (const hour of fields.hours) {
        for (const minute of fields.minutes) {
          const t = Date.UTC(
            day.getUTCFullYear(),
            day.getUTCMonth(),
            day.getUTCDate(),
            hour,
            minute,
            0,
            0,
          );
          if (t > after.getTime() && t <= before.getTime()) {
            fires.push(new Date(t));
          }
        }
      }
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return fires;
}

/**
 * The LATEST fire of `cron` in (after, before] — used to advance
 * monitors.last_run_at to the fire instant that made a run due (prevents
 * immediate re-fire on the recovery pass, DATA_MODEL §7).
 */
export function latestFire(
  cron: string | RestrictedCron,
  after: Date,
  before: Date,
): Date | null {
  const fires = nextFires(cron, after, before);
  return fires.length > 0 ? (fires[fires.length - 1] as Date) : null;
}

/** Due when at least one scheduled fire falls in (lastRunAt, now]. */
export function isDue(cron: string, lastRunAt: Date, now: Date): boolean {
  return nextFires(cron, lastRunAt, now).length > 0;
}
