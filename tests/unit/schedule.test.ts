import { describe, expect, it } from "vitest";
import { isDue, latestFire, MAX_DAY_STEPS, nextFires } from "@/lib/schedule";
import { isValidScheduleCron, parseScheduleInput } from "@/schemas/schedule-input";

// Schedule engine (TEST_PLAN §2.2): fire-time matrix incl. window edges,
// DST-free UTC proof, the 400-day bound, POSIX dom/dow OR rule, dow 7=Sunday,
// and the T16 recovery-pass due-check semantics.

const utc = (iso: string): Date => new Date(iso);

describe("schedule — window edges (after, before]", () => {
  it("fire == after is EXCLUDED, fire == before is INCLUDED", () => {
    const after = utc("2027-03-01T03:00:00.000Z");
    const before = utc("2027-03-01T15:00:00.000Z");
    // `0 3 * * *`: the 03:00 fire equals `after` → excluded; 15:00 > before → out
    expect(nextFires("0 3 * * *", after, before)).toEqual([]);
    // widen by 1 ms past the fire: now included
    expect(nextFires("0 3 * * *", utc("2027-03-01T02:59:59.999Z"), before)).toHaveLength(1);
    // `0 15 * * *`: fire exactly at `before` → included (15:00 pass runs 15:00 monitors)
    const fires = nextFires("0 15 * * *", after, before);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.toISOString()).toBe("2027-03-01T15:00:00.000Z");
  });

  it("fire times are ascending and strictly inside the window", () => {
    const fires = nextFires(
      "*/15 * * * *",
      utc("2027-03-01T10:00:00.000Z"),
      utc("2027-03-01T11:00:00.000Z"),
    );
    expect(fires.map((f) => f.toISOString())).toEqual([
      "2027-03-01T10:15:00.000Z",
      "2027-03-01T10:30:00.000Z",
      "2027-03-01T10:45:00.000Z",
      "2027-03-01T11:00:00.000Z", // == before → included
    ]);
  });
});

describe("schedule — grammar interplay (single-source parse, DEV-8)", () => {
  it("accepts exactly the restricted grammar the zod schema accepts", () => {
    expect(isValidScheduleCron("0 3 * * *")).toBe(true);
    expect(isValidScheduleCron("daily")).toBe(true);
    expect(isValidScheduleCron("0 3 * * * *")).toBe(false); // 6 fields
    expect(isValidScheduleCron("@daily")).toBe(false);
    expect(isValidScheduleCron("bogus")).toBe(false);
    expect(isValidScheduleCron("*/0 * * * *")).toBe(false); // step 0
    expect(isValidScheduleCron("5-1 * * * *")).toBe(false); // reversed range
    expect(isValidScheduleCron("60 * * * *")).toBe(false); // minute 60
  });

  it("a corrupt (out-of-grammar) cron never throws and simply never fires", () => {
    expect(nextFires("garbage garbage garbage", utc("2027-01-01T00:00:00Z"), utc("2027-01-02T00:00:00Z"))).toEqual([]);
    expect(latestFire("garbage", utc("2027-01-01T00:00:00Z"), utc("2027-01-02T00:00:00Z"))).toBeNull();
  });
});

describe("schedule — field semantics", () => {
  it("dom-only: fires on the day of month", () => {
    // window starts just AFTER the March 1 fire → next dom match is April 1
    const fires = nextFires(
      "30 2 1 * *",
      utc("2027-03-01T02:30:00.001Z"),
      utc("2027-04-02T00:00:00.000Z"),
    );
    expect(fires.map((f) => f.getUTCDate())).toEqual([1]);
    expect(fires[0]!.toISOString()).toBe("2027-04-01T02:30:00.000Z");
  });

  it("dow-only: fires on the weekday (0=Sunday)", () => {
    // 2027-03-01 is a Monday; window covers Mon..Sun
    const fires = nextFires(
      "0 0 * * 1",
      utc("2027-03-01T00:00:00.100Z"),
      utc("2027-03-08T00:00:00.000Z"),
    );
    expect(fires.map((f) => f.getUTCDate())).toEqual([8]); // next Monday
    const sundays = nextFires(
      "0 12 * * 0",
      utc("2027-03-01T00:00:00.100Z"),
      utc("2027-03-08T00:00:00.000Z"),
    );
    expect(sundays.map((f) => f.getUTCDate())).toEqual([7]);
    // dow 7 is Sunday too
    const dow7 = nextFires(
      "0 12 * * 7",
      utc("2027-03-01T00:00:00.100Z"),
      utc("2027-03-08T00:00:00.000Z"),
    );
    expect(dow7.map((f) => f.getUTCDate())).toEqual([7]);
  });

  it("dom AND dow both restricted → POSIX OR rule", () => {
    // 2027-03: the 1st is a Monday; the 8th is also a Monday
    const fires = nextFires(
      "0 0 1 * 1", // 1st of month OR any Monday
      utc("2027-02-28T23:00:00.000Z"),
      utc("2027-03-11T00:00:00.000Z"),
    );
    expect(fires.map((f) => f.getUTCDate()).sort()).toEqual([1, 8]);
  });

  it("month field restricts across months", () => {
    const fires = nextFires(
      "0 0 1 2 *", // Feb 1 only
      utc("2027-01-01T00:00:00.000Z"),
      utc("2027-04-01T00:00:00.000Z"),
    );
    expect(fires.map((f) => f.toISOString())).toEqual(["2027-02-01T00:00:00.000Z"]);
  });
});

describe("schedule — bounds and UTC proof", () => {
  it("impossible expressions terminate at the day bound (never hang)", () => {
    const started = Date.now();
    expect(
      nextFires("0 2 31 2 *", utc("2027-01-01T00:00:00Z"), utc("2027-12-31T00:00:00Z")),
    ).toEqual([]); // Feb 31 never exists
    expect(Date.now() - started).toBeLessThan(1000);
    expect(MAX_DAY_STEPS).toBe(400);
  });

  it("DST-free UTC proof: same wall-clock fire across DST-transition months", () => {
    // Europe shifts on 2027-03-28; UTC fire times must not move
    const march = nextFires("0 3 * * *", utc("2027-03-20T00:00:00Z"), utc("2027-03-22T00:00:00Z"));
    const june = nextFires("0 3 * * *", utc("2027-06-20T00:00:00Z"), utc("2027-06-22T00:00:00Z"));
    expect(march[0]!.getUTCHours()).toBe(3);
    expect(june[0]!.getUTCHours()).toBe(3);
  });

  it("range/step fields resolve against the field's own range", () => {
    const fires = nextFires(
      "30 8-10/2 * * *",
      utc("2027-05-01T00:00:00Z"),
      utc("2027-05-02T00:00:00Z"),
    );
    expect(fires.map((f) => f.getUTCHours())).toEqual([8, 10]);
  });
});

describe("schedule — due-check semantics (T16 acceptance)", () => {
  const DAILY = "0 3 * * *";

  it("never-run monitor (lastRunAt = created_at) is due once the first fire passes", () => {
    const createdAt = utc("2027-03-01T02:55:00.000Z");
    const now = utc("2027-03-01T03:00:05.000Z");
    expect(isDue(DAILY, createdAt, now)).toBe(true);
    // created AFTER the fire → not due today
    expect(isDue(DAILY, utc("2027-03-01T03:00:01.000Z"), now)).toBe(false);
  });

  it("recovery-pass skip: run at 03:00 with `0 3 * * *` NOT due again at 15:00", () => {
    const lastRunAt = utc("2027-03-01T03:00:05.000Z"); // the primary pass
    const recoveryNow = utc("2027-03-01T15:00:00.000Z");
    expect(isDue(DAILY, lastRunAt, recoveryNow)).toBe(false);
  });

  it("lastRunAt == the exact fire instant also skips (window is after-exclusive)", () => {
    expect(isDue(DAILY, utc("2027-03-01T03:00:00.000Z"), utc("2027-03-01T15:00:00.000Z"))).toBe(false);
  });

  it("late lastRunAt still skips the same-day fire (no double-run)", () => {
    // ran at 03:00:30 (fire was 03:00:00) — the fire is BEFORE lastRunAt → excluded
    expect(isDue(DAILY, utc("2027-03-01T03:00:30.000Z"), utc("2027-03-01T15:00:00.000Z"))).toBe(false);
  });

  it("frequent schedules are due at the recovery pass", () => {
    // */2h monitor last ran 09:00 — due by 15:00 (10:00..15:00 fires exist)
    expect(isDue("0 */2 * * *", utc("2027-03-01T09:00:00.000Z"), utc("2027-03-01T15:00:05.000Z"))).toBe(true);
  });

  it("latestFire returns the newest fire for last_run_at advancement", () => {
    const fire = latestFire(
      "0 */2 * * *",
      utc("2027-03-01T08:00:00.000Z"),
      utc("2027-03-01T15:00:00.000Z"),
    );
    expect(fire!.toISOString()).toBe("2027-03-01T14:00:00.000Z");
  });

  it("advancing last_run_at to the matched fire prevents immediate re-fire", () => {
    const now = utc("2027-03-01T15:00:05.000Z");
    const fire = latestFire("0 */2 * * *", utc("2027-03-01T09:00:00.000Z"), now)!;
    // exactly the semantics the cron route relies on:
    expect(isDue("0 */2 * * *", fire, now)).toBe(false); // next fire 16:00
    expect(isDue("0 */2 * * *", fire, utc("2027-03-01T16:00:05.000Z"))).toBe(true);
  });
});

describe("schedule — parse result passthrough", () => {
  it("accepts a pre-parsed RestrictedCron (grammar parsed once at the API boundary)", () => {
    const parsed = parseScheduleInput("0 3 * * *")!;
    const fires = nextFires(parsed, utc("2027-03-01T02:00:00Z"), utc("2027-03-01T04:00:00Z"));
    expect(fires).toHaveLength(1);
  });
});
