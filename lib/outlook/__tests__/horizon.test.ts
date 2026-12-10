// [fork] Outlook-Horizont (SPEC 12.47).
import { describe, expect, it } from "vitest";
import { addMonths, horizonEnd, isWithinHorizon, parseHorizon } from "@/lib/outlook/horizon";

describe("addMonths", () => {
  it("keeps the day and clamps it to the end of a shorter month", () => {
    expect(addMonths("2026-12-10", 3)).toBe("2027-03-10");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-03-31", 1)).toBe("2026-04-30");
    expect(addMonths("2026-11-15", 2)).toBe("2027-01-15");
    expect(addMonths("2026-12-10", 24)).toBe("2028-12-10");
  });
});

describe("horizonEnd", () => {
  it("is today + N months for daily", () => {
    expect(horizonEnd("2026-12-10", 3, "daily")).toBe("2027-03-10");
    expect(horizonEnd("2027-01-31", 1, "daily")).toBe("2027-02-28");
  });

  it("starts from the Monday of the current week for weekly", () => {
    expect(horizonEnd("2026-12-07", 3, "weekly")).toBe("2027-03-07"); // Monday
    expect(horizonEnd("2026-12-10", 3, "weekly")).toBe("2027-03-07"); // Thursday
    expect(horizonEnd("2026-12-13", 3, "weekly")).toBe("2027-03-07"); // Sunday
    expect(horizonEnd("2026-12-14", 3, "weekly")).toBe("2027-03-14"); // next Monday
    expect(horizonEnd("2027-06-02", 1, "weekly")).toBe("2027-06-30"); // Monday 2027-05-31 + 1 month
  });

  it("is the last day of the month N months ahead for monthly", () => {
    expect(horizonEnd("2026-12-10", 3, "monthly")).toBe("2027-03-31");
    expect(horizonEnd("2026-12-01", 3, "monthly")).toBe("2027-03-31");
    expect(horizonEnd("2026-12-31", 1, "monthly")).toBe("2027-01-31");
    expect(horizonEnd("2026-11-01", 3, "monthly")).toBe("2027-02-28");
  });

  it("is null for an unlimited horizon", () => {
    for (const cadence of ["daily", "weekly", "monthly"] as const) expect(horizonEnd("2026-12-10", null, cadence)).toBeNull();
  });
});

describe("isWithinHorizon", () => {
  it("includes the limit itself", () => {
    expect(isWithinHorizon("2027-03-10", "2026-12-10", 3, "daily")).toBe(true);
    expect(isWithinHorizon("2027-03-11", "2026-12-10", 3, "daily")).toBe(false);
    expect(isWithinHorizon("2040-01-01", "2026-12-10", null, "daily")).toBe(true);
  });
});

describe("parseHorizon", () => {
  it("accepts 1–24 months or null and a known cadence", () => {
    expect(parseHorizon({ months: 1, cadence: "daily" })).toEqual({ months: 1, cadence: "daily" });
    expect(parseHorizon({ months: 24, cadence: "monthly" })).toEqual({ months: 24, cadence: "monthly" });
    expect(parseHorizon({ months: null, cadence: "weekly" })).toEqual({ months: null, cadence: "weekly" });
  });

  it("rejects anything else", () => {
    const invalid = [
      null,
      undefined,
      "3",
      {},
      { months: 0, cadence: "daily" },
      { months: 25, cadence: "daily" },
      { months: 1.5, cadence: "daily" },
      { months: "3", cadence: "daily" },
      { months: 3, cadence: "yearly" },
      { months: 3 },
    ];
    for (const value of invalid) expect(parseHorizon(value)).toBeNull();
  });
});
