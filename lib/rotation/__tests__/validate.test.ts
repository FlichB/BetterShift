import { describe, expect, it } from "vitest";
import { addedMemberIds, checkPastReinforcedDates, validateRange, validateRotationInput, validateYearDeltaOverride } from "@/lib/rotation/validate";

const valid = {
  name: "Samstagsdienst",
  calendarId: "cal",
  presetId: "preset",
  memberIds: ["a", "b", "c", "d"],
  perShift: 2,
  period: "week",
  periodDays: null,
  startDate: "2026-11-02",
  startOffset: 0,
  weekdays: [6],
  skipDates: [{ date: "2026-12-26", reason: "Inventur" }],
  closedTitle: "HeimkinoWelt geschlossen",
  holidayCalendarId: "holidays",
  holidayOpenDates: ["2026-12-08"],
  entryTitle: "{Nickname} Dienst",
  dayOffEnabled: false,
  dayOffTitle: "{Nickname} dienstfrei",
  dayOffTiming: "after",
  dayOffExcludedIds: [] as string[],
  yearlyFairness: false,
  minPresent: null as number | null,
  requireExperienced: false,
  experiencedIds: [] as string[],
  reinforcedDates: [] as { date: string; perShift: number }[],
};

describe("validateRotationInput", () => {
  it("accepts a valid rotation and trims the name", () => {
    const result = validateRotationInput({ ...valid, name: "  Samstagsdienst " });
    expect(result).toEqual({ ok: true, value: { ...valid, name: "Samstagsdienst" } });
  });

  // [fork] SPEC 12.51
  it("returns the auto-extend fields only when sent, and checks them", () => {
    const plain = validateRotationInput(valid);
    expect(plain.ok && ("autoExtendEnabled" in plain.value || "autoExtendMonths" in plain.value)).toBe(false);
    expect(validateRotationInput({ ...valid, autoExtendEnabled: true, autoExtendMonths: 24 })).toMatchObject({
      ok: true,
      value: { autoExtendEnabled: true, autoExtendMonths: 24 },
    });
    expect(validateRotationInput({ ...valid, autoExtendMonths: 1 })).toMatchObject({ ok: true, value: { autoExtendMonths: 1 } });
    expect(validateRotationInput({ ...valid, autoExtendEnabled: "yes" })).toEqual({ ok: false, error: "autoExtendEnabled" });
    for (const autoExtendMonths of [0, 25, 1.5, null, "6"]) {
      expect(validateRotationInput({ ...valid, autoExtendMonths })).toEqual({ ok: false, error: "autoExtendMonths" });
    }
  });

  it("defaults optional fields", () => {
    const { startOffset, skipDates, periodDays, closedTitle, holidayCalendarId, holidayOpenDates, ...rest } = valid;
    void startOffset; void skipDates; void periodDays; void closedTitle; void holidayCalendarId; void holidayOpenDates;
    const result = validateRotationInput(rest);
    expect(result.ok && result.value).toMatchObject({
      startOffset: 0,
      skipDates: [],
      periodDays: null,
      closedTitle: "Geschlossen",
      holidayCalendarId: null,
      holidayOpenDates: [],
    });
  });

  it.each([
    [{ name: "" }, "name"],
    [{ name: "x".repeat(101) }, "name"],
    [{ calendarId: 1 }, "calendarId"],
    [{ presetId: "" }, "presetId"],
    [{ memberIds: ["a", "a", "b"] }, "members"],
    [{ memberIds: ["a"] }, "members"],
    [{ perShift: 0 }, "perShift"],
    [{ perShift: 1.5 }, "perShift"],
    [{ period: "month" }, "period"],
    [{ period: "days", periodDays: null }, "periodDays"],
    [{ period: "days", periodDays: 400 }, "periodDays"],
    [{ startDate: "2026-02-30" }, "startDate"],
    [{ startOffset: 4 }, "startOffset"],
    [{ weekdays: [0] }, "weekdays"],
    [{ weekdays: [6, 6] }, "weekdays"],
    [{ skipDates: ["2026-12-26"] }, "skipDates"],
    [{ skipDates: [{ date: "morgen", reason: "x" }] }, "skipDates"],
    [{ skipDates: [{ date: "2026-12-26", reason: " " }] }, "skipDates"],
    [{ skipDates: [{ date: "2026-12-26", reason: "x".repeat(101) }] }, "skipDates"],
    [{ closedTitle: "" }, "closedTitle"],
    [{ closedTitle: "x".repeat(101) }, "closedTitle"],
    [{ holidayCalendarId: 5 }, "holidayCalendar"],
    [{ holidayOpenDates: ["2026-02-30"] }, "holidayOpenDates"],
  ])("rejects %o with %s", (patch, error) => {
    expect(validateRotationInput({ ...valid, ...patch })).toEqual({ ok: false, error });
  });

  it("sorts Ausfalltage, trims reasons and keeps the last entry per date", () => {
    const result = validateRotationInput({
      ...valid,
      skipDates: [
        { date: "2026-12-31", reason: " Silvester " },
        { date: "2026-12-24", reason: "Heiligabend" },
        { date: "2026-12-31", reason: "Jahresabschluss" },
      ],
    });
    expect(result.ok && result.value.skipDates).toEqual([
      { date: "2026-12-24", reason: "Heiligabend" },
      { date: "2026-12-31", reason: "Jahresabschluss" },
    ]);
  });

  it("ignores periodDays unless period is days", () => {
    const result = validateRotationInput({ ...valid, periodDays: 5 });
    expect(result.ok && result.value.periodDays).toBeNull();
  });

  it("rejects non-objects", () => {
    expect(validateRotationInput(null)).toEqual({ ok: false, error: "name" });
  });
});

describe("validateRange", () => {
  it("accepts up to 366 days", () => {
    expect(validateRange({ from: "2026-11-01", to: "2027-11-01" })).toEqual({
      ok: true,
      value: { from: "2026-11-01", to: "2027-11-01" },
    });
  });

  it.each([
    [{ from: "2026-11-02", to: "2026-11-01" }],
    [{ from: "2026-11-01", to: "2027-11-03" }],
    [{ from: "x", to: "2026-11-01" }],
    [{}],
  ])("rejects %o", (body) => {
    expect(validateRange(body)).toEqual({ ok: false, error: "range" });
  });
});

describe("entryTitle", () => {
  it("defaults to the standard template and trims", () => {
    const withoutTitle: Record<string, unknown> = { ...valid };
    delete withoutTitle.entryTitle;
    const result = validateRotationInput(withoutTitle);
    expect(result.ok && result.value.entryTitle).toBe("{Nickname} Dienst");
    const trimmed = validateRotationInput({ ...valid, entryTitle: "  {Name}  " });
    expect(trimmed.ok && trimmed.value.entryTitle).toBe("{Name}");
  });

  it("rejects invalid templates", () => {
    for (const entryTitle of ["{Dienst}", "{Datum} {Name}", "", 42]) {
      expect(validateRotationInput({ ...valid, entryTitle })).toEqual({ ok: false, error: "entryTitle" });
    }
  });
});

describe("reinforcedDates", () => {
  const today = "2026-11-01";
  const check = (reinforcedDates: unknown, patch: object = {}) =>
    validateRotationInput({ ...valid, memberIds: ["u1", "u2", "u3", "u4"], perShift: 2, ...patch, reinforcedDates }, today);

  it("defaults to none and sorts by date", () => {
    const body: Record<string, unknown> = { ...valid };
    delete body.reinforcedDates;
    const none = validateRotationInput(body, today);
    expect(none.ok && none.value.reinforcedDates).toEqual([]);
    const sorted = check([{ date: "2026-12-19", perShift: 3 }, { date: "2026-12-05", perShift: 4 }]);
    expect(sorted.ok && sorted.value.reinforcedDates).toEqual([{ date: "2026-12-05", perShift: 4 }, { date: "2026-12-19", perShift: 3 }]);
  });

  it("rejects future entries that are not above perShift or above the Teilnehmer count", () => {
    expect(check([{ date: "2026-12-19", perShift: 2 }])).toEqual({ ok: false, error: "reinforcedDates" });
    expect(check([{ date: "2026-12-19", perShift: 5 }])).toEqual({ ok: false, error: "reinforcedDates" });
    expect(check([{ date: "2026-12-19", perShift: 3 }], { perShift: 3 })).toEqual({ ok: false, error: "reinforcedDates" });
  });

  it("rejects malformed and duplicate entries", () => {
    for (const bad of [[{ date: "2026-13-01", perShift: 3 }], [{ date: "2026-12-19", perShift: 2.5 }], ["2026-12-19"], [{ date: "2026-12-19", perShift: 3 }, { date: "2026-12-19", perShift: 4 }]]) {
      expect(check(bad)).toEqual({ ok: false, error: "reinforcedDates" });
    }
  });

  it("keeps past entries even when they no longer fit", () => {
    const result = check([{ date: "2026-10-03", perShift: 6 }]);
    expect(result.ok && result.value.reinforcedDates).toEqual([{ date: "2026-10-03", perShift: 6 }]);
  });
});

describe("checkPastReinforcedDates", () => {
  const today = "2026-11-01";
  const stored = [
    { date: "2026-10-03", perShift: 3 },
    { date: "2026-10-17", perShift: 4 },
    { date: "2026-12-19", perShift: 3 },
  ];

  it("rejects removing a past entry", () => {
    expect(checkPastReinforcedDates(stored, [stored[1], stored[2]], today)).toBe("reinforcedDates");
  });

  it("rejects changing a past entry's size", () => {
    expect(checkPastReinforcedDates(stored, [{ ...stored[0], perShift: 4 }, stored[1], stored[2]], today)).toBe(
      "reinforcedDates"
    );
  });

  it("rejects adding a past entry", () => {
    expect(checkPastReinforcedDates(stored, [stored[0], { date: "2026-10-10", perShift: 3 }, stored[1], stored[2]], today)).toBe(
      "reinforcedDates"
    );
  });

  it("accepts unchanged past entries with new or changed future ones", () => {
    expect(checkPastReinforcedDates(stored, [stored[0], stored[1], { date: "2026-11-01", perShift: 3 }], today)).toBeNull();
  });
});

// [fork] Dienstfrei
describe("dayOff fields", () => {
  it("defaults dayOffTiming to after and accepts before", () => {
    const b: Record<string, unknown> = { ...valid };
    delete b.dayOffTiming;
    const r = validateRotationInput(b);
    expect(r.ok && r.value.dayOffTiming).toBe("after");
    const r2 = validateRotationInput({ ...valid, dayOffTiming: "before" });
    expect(r2.ok && r2.value.dayOffTiming).toBe("before");
  });
  it("rejects an unknown dayOffTiming", () => {
    expect(validateRotationInput({ ...valid, dayOffTiming: "monday" })).toEqual({ ok: false, error: "dayOffTiming" });
  });
  it("default to off with the standard template", () => {
    const body: Record<string, unknown> = { ...valid };
    delete body.dayOffEnabled;
    delete body.dayOffTitle;
    const result = validateRotationInput(body);
    expect(result.ok && [result.value.dayOffEnabled, result.value.dayOffTitle]).toEqual([false, "{Nickname} dienstfrei"]);
  });

  it("rejects an empty template and a non-boolean switch", () => {
    expect(validateRotationInput({ ...valid, dayOffTitle: "" })).toEqual({ ok: false, error: "dayOffTitle" });
    expect(validateRotationInput({ ...valid, dayOffEnabled: "yes" })).toEqual({ ok: false, error: "dayOffEnabled" });
  });

  it("accepts Teilnehmer without Dienstfrei only from the member list", () => {
    const excluded = validateRotationInput({ ...valid, dayOffExcludedIds: [valid.memberIds[1], valid.memberIds[1]] });
    expect(excluded.ok && excluded.value.dayOffExcludedIds).toEqual([valid.memberIds[1]]);
    expect(validateRotationInput({ ...valid, dayOffExcludedIds: ["stranger"] })).toEqual({ ok: false, error: "dayOffExcluded" });
    expect(validateRotationInput({ ...valid, dayOffExcludedIds: "u1" })).toEqual({ ok: false, error: "dayOffExcluded" });
  });
});

describe("yearlyFairness", () => {
  it("defaults to false and must be a boolean", () => {
    const ok = validateRotationInput({ ...valid });
    expect(ok.ok && ok.value.yearlyFairness).toBe(false);
    const on = validateRotationInput({ ...valid, yearlyFairness: true });
    expect(on.ok && on.value.yearlyFairness).toBe(true);
    expect(validateRotationInput({ ...valid, yearlyFairness: "yes" })).toEqual({ ok: false, error: "yearlyFairness" });
  });
});

describe("validateYearDeltaOverride", () => {
  it("accepts 0–52 or null for a year and user", () => {
    expect(validateYearDeltaOverride({ year: 2027, userId: "u", delta: 3 })).toEqual({ ok: true, value: { year: 2027, userId: "u", delta: 3 } });
    expect(validateYearDeltaOverride({ year: 2027, userId: "u", delta: null })).toEqual({ ok: true, value: { year: 2027, userId: "u", delta: null } });
  });

  it.each([
    [{ year: 2027, userId: "u", delta: -1 }],
    [{ year: 2027, userId: "u", delta: 53 }],
    [{ year: 2027, userId: "u", delta: 1.5 }],
    [{ year: 1999, userId: "u", delta: 1 }],
    [{ year: 2027, userId: "", delta: 1 }],
    [{ year: 2027, userId: "u" }],
    [null],
  ])("rejects %j", (body) => {
    expect(validateYearDeltaOverride(body)).toEqual({ ok: false, error: "yearDelta" });
  });
});

describe("minPresent", () => {
  it("defaults minPresent to null (off)", () => {
    const { minPresent, ...rest } = valid;
    void minPresent;
    const r = validateRotationInput(rest);
    expect(r.ok && r.value.minPresent).toBeNull();
  });
  it("accepts minPresent between 1 and Teilnehmer - 1", () => {
    for (const n of [1, valid.memberIds.length - 1]) {
      const r = validateRotationInput({ ...valid, minPresent: n });
      expect(r.ok && r.value.minPresent).toBe(n);
    }
  });
  it("rejects minPresent outside 1 … Teilnehmer - 1 or not an integer", () => {
    for (const n of [0, valid.memberIds.length, 2.5, "3"]) {
      expect(validateRotationInput({ ...valid, minPresent: n })).toEqual({ ok: false, error: "minPresent" });
    }
  });
});

describe("addedMemberIds (SPEC 12.48)", () => {
  it("counts only Teilnehmer that were not stored before, in their new order", () => {
    expect(addedMemberIds(["a", "b", "c"], ["c", "a", "b"])).toEqual([]);
    expect(addedMemberIds(["a", "b", "c"], ["a", "c"])).toEqual([]);
    expect(addedMemberIds(["a", "b"], ["d", "a", "b", "e"])).toEqual(["d", "e"]);
    expect(addedMemberIds(["a", "b"], ["b", "x"])).toEqual(["x"]);
    expect(addedMemberIds([], ["a"])).toEqual(["a"]);
  });
});

// [fork] SPEC 12.57
describe("experienced", () => {
  it("defaults to off and nobody experienced", () => {
    const { requireExperienced, experiencedIds, ...rest } = valid;
    void requireExperienced;
    void experiencedIds;
    expect(validateRotationInput(rest)).toMatchObject({ ok: true, value: { requireExperienced: false, experiencedIds: [] } });
  });

  it("accepts members as experienced and drops duplicates", () => {
    expect(validateRotationInput({ ...valid, requireExperienced: true, experiencedIds: ["a", "c", "a"] })).toMatchObject({
      ok: true,
      value: { requireExperienced: true, experiencedIds: ["a", "c"] },
    });
  });

  it("rejects non-members and non-booleans", () => {
    expect(validateRotationInput({ ...valid, experiencedIds: ["x"] })).toEqual({ ok: false, error: "experienced" });
    expect(validateRotationInput({ ...valid, experiencedIds: "a" })).toEqual({ ok: false, error: "experienced" });
    expect(validateRotationInput({ ...valid, requireExperienced: "yes" })).toEqual({ ok: false, error: "requireExperienced" });
  });

  it("needs at least 2 Plätze per duty for the rule", () => {
    expect(validateRotationInput({ ...valid, perShift: 1, requireExperienced: true })).toEqual({ ok: false, error: "requireExperienced" });
    expect(validateRotationInput({ ...valid, perShift: 1, requireExperienced: false, experiencedIds: ["a"] })).toMatchObject({ ok: true });
  });
});
