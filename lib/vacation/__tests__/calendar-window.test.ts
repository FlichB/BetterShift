// [fork] Urlaubskalender views: window and navigation math.
import { describe, expect, it } from "vitest";
import {
  addMonths,
  calendarWindow,
  focusFromSlider,
  focusWithYear,
  isoWeek,
  isoWeeksInYear,
  isWeekend,
  monthStarts,
  navYear,
  sliderRange,
  sliderValue,
  spanInWindow,
  stepFocus,
  windowDates,
  windowYears,
  withYear,
} from "@/lib/vacation/calendar-window";

describe("month arithmetic", () => {
  it("clamps the day to the target month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonths("2026-03-10", -14)).toBe("2025-01-10");
  });

  it("moves a leap day into a common year", () => {
    expect(withYear("2028-02-29", 2027)).toBe("2027-02-28");
    expect(withYear("2026-07-04", 2030)).toBe("2030-07-04");
  });
});

describe("ISO weeks", () => {
  it("counts 52 or 53 weeks", () => {
    expect(isoWeeksInYear(2026)).toBe(53); // 01.01.2026 is a Thursday
    expect(isoWeeksInYear(2025)).toBe(52);
    expect(isoWeeksInYear(2020)).toBe(53); // leap year starting on a Wednesday
  });

  it("assigns border days to the week-based year", () => {
    expect(isoWeek("2027-01-01")).toEqual({ year: 2026, week: 53 });
    expect(isoWeek("2024-12-30")).toEqual({ year: 2025, week: 1 });
    expect(isoWeek("2026-12-14")).toEqual({ year: 2026, week: 51 });
  });

  it("knows weekends", () => {
    expect(isWeekend("2026-12-12")).toBe(true);
    expect(isWeekend("2026-12-13")).toBe(true);
    expect(isWeekend("2026-12-14")).toBe(false);
  });
});

describe("calendarWindow", () => {
  it("Jahr: twelve months from the first of the focus month", () => {
    expect(calendarWindow("year", "2026-01-01")).toEqual({ from: "2026-01-01", to: "2026-12-31", days: 365 });
    expect(calendarWindow("year", "2026-03-17")).toEqual({ from: "2026-03-01", to: "2027-02-28", days: 365 });
    expect(calendarWindow("year", "2027-03-01")).toEqual({ from: "2027-03-01", to: "2028-02-29", days: 366 });
  });

  it("5 Wochen: Monday to Sunday with the focus week in the middle", () => {
    // 2026-12-16 is a Wednesday; its week runs 14.–20.12.
    expect(calendarWindow("weeks", "2026-12-16")).toEqual({ from: "2026-11-30", to: "2027-01-03", days: 35 });
    expect(calendarWindow("weeks", "2026-12-14")).toEqual(calendarWindow("weeks", "2026-12-20"));
  });

  it("Woche: seven days from the focus day", () => {
    expect(calendarWindow("week", "2026-12-30")).toEqual({ from: "2026-12-30", to: "2027-01-05", days: 7 });
  });

  it("lists its days and years", () => {
    const window = calendarWindow("week", "2026-12-30");
    expect(windowDates(window)).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05"]);
    expect(windowYears(window)).toEqual([2026, 2027]);
    expect(windowYears(calendarWindow("year", "2026-01-01"))).toEqual([2026]);
  });

  it("lists the month starts inside the window", () => {
    const starts = monthStarts(calendarWindow("weeks", "2026-12-16"));
    expect(starts).toEqual([
      { date: "2026-12-01", offset: 1 },
      { date: "2027-01-01", offset: 32 },
    ]);
    expect(monthStarts(calendarWindow("year", "2026-03-05"))).toHaveLength(12);
  });
});

describe("spanInWindow", () => {
  const window = calendarWindow("week", "2026-12-14");
  it("clips to the window", () => {
    expect(spanInWindow(window, "2026-12-10", "2026-12-15")).toEqual({ offset: 0, length: 2 });
    expect(spanInWindow(window, "2026-12-16", "2026-12-16")).toEqual({ offset: 2, length: 1 });
    expect(spanInWindow(window, "2026-12-19", "2027-01-10")).toEqual({ offset: 5, length: 2 });
  });
  it("is null outside", () => {
    expect(spanInWindow(window, "2026-12-01", "2026-12-13")).toBeNull();
    expect(spanInWindow(window, "2026-12-21", "2026-12-22")).toBeNull();
  });
});

describe("navigation", () => {
  it("steps by month, week or day", () => {
    expect(stepFocus("year", "2026-12-01", 1)).toBe("2027-01-01");
    expect(stepFocus("weeks", "2026-12-16", -1)).toBe("2026-12-09");
    expect(stepFocus("week", "2026-12-31", 1)).toBe("2027-01-01");
  });

  it("maps the slider within the year", () => {
    expect(sliderRange("year", 2026)).toEqual({ min: 1, max: 12 });
    expect(sliderRange("weeks", 2026)).toEqual({ min: 1, max: 53 });
    expect(sliderRange("week", 2028)).toEqual({ min: 1, max: 366 });

    expect(sliderValue("year", "2026-03-17")).toBe(3);
    expect(sliderValue("weeks", "2026-12-16")).toBe(51);
    expect(sliderValue("week", "2026-02-01")).toBe(32);
    // 01.01.2027 lies in week 53 of 2026, so the navigation stays in 2026.
    expect(sliderValue("weeks", "2027-01-01")).toBe(53);
    expect(navYear("weeks", "2027-01-01")).toBe(2026);
    expect(navYear("week", "2027-01-01")).toBe(2027);

    expect(focusFromSlider("year", 2026, 3)).toBe("2026-03-01");
    expect(focusFromSlider("weeks", 2026, 1)).toBe("2025-12-29");
    expect(focusFromSlider("weeks", 2026, 51)).toBe("2026-12-14");
    expect(focusFromSlider("week", 2026, 32)).toBe("2026-02-01");
    expect(focusFromSlider("week", 2026, 999)).toBe("2026-12-31");
  });

  it("keeps the month, week or day when the year changes", () => {
    expect(focusWithYear("year", "2026-03-01", 2027)).toBe("2027-03-01");
    expect(focusWithYear("weeks", "2026-12-30", 2025)).toBe("2025-12-22"); // week 53 → last week 52
    expect(focusWithYear("week", "2028-02-29", 2027)).toBe("2027-02-28");
  });

  it("round-trips slider positions", () => {
    for (const view of ["year", "weeks", "week"] as const) {
      const { min, max } = sliderRange(view, 2026);
      for (const value of [min, Math.floor((min + max) / 2), max]) {
        const focus = focusFromSlider(view, 2026, value);
        expect(sliderValue(view, focus)).toBe(value);
        expect(navYear(view, focus)).toBe(2026);
      }
    }
  });
});
