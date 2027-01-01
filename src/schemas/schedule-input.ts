// Restricted 5-field cron grammar (ARCH §4.3) — THE single source of the
// grammar (T31's "schedule regex single-source import check"). Accepted at
// input only: the alias `daily` → `0 3 * * *`.
//
// Fields: minute hour dom month dow; each `*` | `n` | `a-b` | `*/n` |
// `a-b/n`. No seconds, no names, no @macros, no step 0, no reversed ranges.

const FIELD_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // dom
  [1, 12], // month
  [0, 7], // dow (0 = Sunday; 7 accepted, normalized at parse time)
];

const BASE = /^(?:\*|\d+|\d+-\d+)$/;
const STEP = /^(?:\*\/(\d+)|(\d+)-(\d+)\/(\d+))$/;

/** Parsed restricted cron (field value lists resolved by the scheduler, T16). */
export interface RestrictedCron {
  fields: ReadonlyArray<readonly [string, number, number]>;
  source: string;
}

/**
 * Validate + parse a restricted cron expression or the `daily` alias.
 * Returns null for anything outside the grammar (never throws).
 */
export function parseScheduleInput(input: string): RestrictedCron | null {
  const value = input.trim().toLowerCase();
  if (value === "daily") {
    return parseScheduleInput("0 3 * * *");
  }
  const rawFields = value.split(/\s+/);
  if (rawFields.length !== 5) {
    return null;
  }
  const fields: Array<readonly [string, number, number]> = [];
  for (let i = 0; i < 5; i += 1) {
    const raw = rawFields[i];
    if (raw === undefined) {
      return null;
    }
    const [min, max] = FIELD_RANGES[i] as readonly [number, number];
    if (BASE.test(raw)) {
      if (raw === "*") {
        fields.push(["*", min, max]);
        continue;
      }
      if (raw.includes("-")) {
        const [a, b] = raw.split("-").map(Number);
        if (a === undefined || b === undefined || !Number.isInteger(a) || !Number.isInteger(b)) {
          return null;
        }
        if (a < min || b > max || a > b) {
          return null;
        }
        fields.push([raw, a, b]);
        continue;
      }
      const n = Number(raw);
      if (!Number.isInteger(n) || n < min || n > max) {
        return null;
      }
      fields.push([raw, n, n]);
      continue;
    }
    const stepMatch = STEP.exec(raw);
    if (stepMatch === null) {
      return null;
    }
    const starStep = stepMatch[1];
    if (starStep !== undefined) {
      const step = Number(starStep);
      if (!Number.isInteger(step) || step < 1) {
        return null;
      }
      fields.push([raw, min, max]);
      continue;
    }
    // range/step form: a-b/n
    const a = Number(stepMatch[2]);
    const b = Number(stepMatch[3]);
    const step = Number(stepMatch[4]);
    if (
      !Number.isInteger(a) ||
      !Number.isInteger(b) ||
      !Number.isInteger(step) ||
      step < 1 ||
      a < min ||
      b > max ||
      a > b
    ) {
      return null;
    }
    fields.push([raw, a, b]);
  }
  return { fields, source: rawFields.join(" ") };
}

/** Grammar check only (no parse result needed). */
export function isValidScheduleCron(input: string): boolean {
  return parseScheduleInput(input) !== null;
}
