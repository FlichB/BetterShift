// [fork] Urlaub: pure validation (SPEC 12.43 points 1, 5).
import { describe, expect, it } from "vitest";
import { expandRange, rangeDays, spansOverlap } from "@/lib/vacation/dates";
import { checkCancel, checkChange, checkNewRange, parseNote, parsePreviewAction, parseRangeBody } from "@/lib/vacation/validate";

const today = "2027-03-10";

describe("ranges", () => {
  it("expands inclusive ranges", () => {
    expect(expandRange({ from: "2027-02-27", to: "2027-03-02" })).toEqual(["2027-02-27", "2027-02-28", "2027-03-01", "2027-03-02"]);
    expect(rangeDays({ from: "2027-01-01", to: "2027-01-01" })).toBe(1);
  });
});

describe("parseRangeBody", () => {
  it("accepts a valid body and trims the note", () => {
    expect(parseRangeBody({ startDate: "2027-07-05", endDate: "2027-07-16", note: "  Meer " })).toEqual({
      ok: true,
      value: { startDate: "2027-07-05", endDate: "2027-07-16", startTime: null, endTime: null, note: "Meer" },
    });
  });
  it("rejects bad dates and reversed ranges", () => {
    expect(parseRangeBody({ startDate: "2027-7-5", endDate: "2027-07-16" })).toEqual({ ok: false, error: "invalid" });
    expect(parseRangeBody({ startDate: "2027-07-16", endDate: "2027-07-05" })).toEqual({ ok: false, error: "invalid" });
    expect(parseRangeBody({ startDate: "2027-02-30", endDate: "2027-03-01" })).toEqual({ ok: false, error: "invalid" });
  });
  it("rejects long notes", () => {
    expect(parseRangeBody({ startDate: "2027-07-05", endDate: "2027-07-05", note: "x".repeat(501) })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("parseNote", () => {
  it("requires a reason when asked", () => {
    expect(parseNote("  ", true)).toEqual({ ok: false, error: "reasonRequired" });
    expect(parseNote(undefined, false)).toEqual({ ok: true, value: null });
  });
});

describe("checkNewRange", () => {
  it("needs a start after today, at most 366 days and no overlap", () => {
    expect(checkNewRange({ from: "2027-03-10", to: "2027-03-12", startTime: null, endTime: null }, today, [])).toBe("begun");
    expect(checkNewRange({ from: "2027-03-11", to: "2028-03-11", startTime: null, endTime: null }, today, [])).toBe("tooLong");
    expect(checkNewRange({ from: "2027-04-01", to: "2027-04-05", startTime: null, endTime: null }, today, [{ from: "2027-04-05", to: "2027-04-09", startTime: null, endTime: null }])).toBe("overlap");
    expect(checkNewRange({ from: "2027-04-01", to: "2027-04-04", startTime: null, endTime: null }, today, [{ from: "2027-04-05", to: "2027-04-09", startTime: null, endTime: null }])).toBeNull();
  });
});

describe("checkChange", () => {
  it("allows any future change of a vacation that has not begun", () => {
    expect(checkChange({ from: "2027-04-01", to: "2027-04-05", startTime: null, endTime: null }, { from: "2027-04-02", to: "2027-04-09", startTime: null, endTime: null }, today, [])).toBeNull();
    expect(checkChange({ from: "2027-04-01", to: "2027-04-05", startTime: null, endTime: null }, { from: "2027-03-10", to: "2027-04-09", startTime: null, endTime: null }, today, [])).toBe("begun");
  });
  it("only moves the end of a running vacation, not before today", () => {
    const running = { from: "2027-03-08", to: "2027-03-20", startTime: null, endTime: null };
    expect(checkChange(running, { from: "2027-03-08", to: "2027-03-12", startTime: null, endTime: null }, today, [])).toBeNull();
    expect(checkChange(running, { from: "2027-03-08", to: "2027-03-09", startTime: null, endTime: null }, today, [])).toBe("begun");
    expect(checkChange(running, { from: "2027-03-09", to: "2027-03-20", startTime: null, endTime: null }, today, [])).toBe("begun");
  });
  it("keeps shortening and extending a running whole-day vacation as before", () => {
    const running = { from: "2027-03-10", to: "2027-03-14", startTime: null, endTime: null };
    expect(checkChange(running, { from: "2027-03-10", to: "2027-03-10", startTime: null, endTime: null }, today, [])).toBeNull();
    expect(checkChange(running, { from: "2027-03-10", to: "2027-03-20", startTime: null, endTime: null }, today, [])).toBeNull();
  });
  it("freezes a timed absence once its day has begun (SPEC 12.46)", () => {
    const timedToday = { from: today, to: today, startTime: "08:00", endTime: "12:00" };
    expect(checkChange(timedToday, { from: today, to: today, startTime: "09:00", endTime: "12:00" }, today, [])).toBe("begun");
    expect(checkChange(timedToday, { from: today, to: today, startTime: null, endTime: null }, today, [])).toBe("begun");
    expect(checkChange({ from: today, to: "2027-03-12", startTime: null, endTime: null }, { from: today, to: today, startTime: "08:00", endTime: "12:00" }, today, [])).toBe("begun");
    // A timed absence that has not begun can still be retimed.
    const timedLater = { from: "2027-03-11", to: "2027-03-11", startTime: "08:00", endTime: "12:00" };
    expect(checkChange(timedLater, { from: "2027-03-11", to: "2027-03-11", startTime: "09:00", endTime: "12:00" }, today, [])).toBeNull();
  });
  it("rejects past vacations and overlaps", () => {
    expect(checkChange({ from: "2027-03-01", to: "2027-03-05", startTime: null, endTime: null }, { from: "2027-03-01", to: "2027-03-12", startTime: null, endTime: null }, today, [])).toBe("begun");
    expect(checkChange({ from: "2027-04-01", to: "2027-04-05", startTime: null, endTime: null }, { from: "2027-04-01", to: "2027-04-10", startTime: null, endTime: null }, today, [{ from: "2027-04-10", to: "2027-04-12", startTime: null, endTime: null }])).toBe("overlap");
  });
});

describe("checkCancel", () => {
  it("cancels only vacations that have not begun", () => {
    expect(checkCancel({ from: "2027-03-11", to: "2027-03-15" }, today)).toBeNull();
    expect(checkCancel({ from: "2027-03-10", to: "2027-03-15" }, today)).toBe("begun");
  });
});

describe("parsePreviewAction", () => {
  it("reads the action from body.action", () => {
    expect(parsePreviewAction({ action: { kind: "enter", userId: "u1", startDate: "2027-04-01", endDate: "2027-04-03" } })).toEqual({
      ok: true,
      value: { kind: "enter", userId: "u1", startDate: "2027-04-01", endDate: "2027-04-03", startTime: null, endTime: null },
    });
    expect(parsePreviewAction({ action: { kind: "approve", vacationId: "v1" } })).toEqual({ ok: true, value: { kind: "approve", vacationId: "v1" } });
    expect(parsePreviewAction({ action: { kind: "approveChange", changeId: "c1" } })).toEqual({ ok: true, value: { kind: "approveChange", changeId: "c1" } });
  });

  it("rejects a flat body, unknown kinds and missing ids", () => {
    expect(parsePreviewAction({ kind: "approve", vacationId: "v1" })).toEqual({ ok: false, error: "invalid" });
    expect(parsePreviewAction({ action: { kind: "bogus" } })).toEqual({ ok: false, error: "invalid" });
    expect(parsePreviewAction({ action: { kind: "cancel" } })).toEqual({ ok: false, error: "invalid" });
    expect(parsePreviewAction({ action: { kind: "change", vacationId: "v1", startDate: "2027-04-03", endDate: "2027-04-01" } })).toEqual({ ok: false, error: "invalid" });
    expect(parsePreviewAction(null)).toEqual({ ok: false, error: "invalid" });
  });
});

describe("timed absences (SPEC 12.46)", () => {
  const full = (from: string, to = from) => ({ from, to, startTime: null, endTime: null });
  const timed = (day: string, startTime: string, endTime: string) => ({ from: day, to: day, startTime, endTime });

  it("parses a timed body and rejects broken ones", () => {
    expect(parseRangeBody({ startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00" })).toEqual({
      ok: true,
      value: { startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00", note: null },
    });
    expect(parseRangeBody({ startDate: "2027-01-13", endDate: "2027-01-13" })).toMatchObject({ ok: true, value: { startTime: null, endTime: null } });
    expect(parseRangeBody({ startDate: "2027-01-13", endDate: "2027-01-14", startTime: "08:00", endTime: "10:00" })).toEqual({ ok: false, error: "invalidTime" });
    expect(parseRangeBody({ startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00" })).toEqual({ ok: false, error: "invalidTime" });
    expect(parseRangeBody({ startDate: "2027-01-13", endDate: "2027-01-13", startTime: "10:00", endTime: "10:00" })).toEqual({ ok: false, error: "invalidTime" });
    expect(parseRangeBody({ startDate: "2027-01-13", endDate: "2027-01-13", startTime: "8:00", endTime: "10:00" })).toEqual({ ok: false, error: "invalidTime" });
  });

  it("overlaps by day for full days and by time for timed absences", () => {
    expect(spansOverlap(full("2027-01-13"), timed("2027-01-13", "08:00", "10:00"))).toBe(true);
    expect(spansOverlap(timed("2027-01-13", "08:00", "10:00"), timed("2027-01-13", "10:00", "12:00"))).toBe(false);
    expect(spansOverlap(timed("2027-01-13", "08:00", "10:30"), timed("2027-01-13", "10:00", "12:00"))).toBe(true);
    expect(spansOverlap(timed("2027-01-13", "08:00", "10:00"), timed("2027-01-14", "08:00", "10:00"))).toBe(false);
    expect(spansOverlap(full("2027-01-10", "2027-01-20"), full("2027-01-20", "2027-01-22"))).toBe(true);
  });

  it("checks a new timed absence against existing ones", () => {
    const today = "2027-01-01";
    expect(checkNewRange(timed("2027-01-13", "14:00", "17:00"), today, [timed("2027-01-13", "08:00", "10:00")])).toBeNull();
    expect(checkNewRange(timed("2027-01-13", "09:00", "11:00"), today, [timed("2027-01-13", "08:00", "10:00")])).toBe("overlap");
    expect(checkNewRange(timed("2027-01-13", "09:00", "11:00"), today, [full("2027-01-12", "2027-01-14")])).toBe("overlap");
    expect(checkNewRange(timed("2027-01-01", "09:00", "11:00"), today, [])).toBe("begun");
  });
});
