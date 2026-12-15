// [fork] SPEC 12.57: at least one experienced person per duty, fairness unchanged.
import { describe, expect, it } from "vitest";
import { generateDuties } from "@/lib/rotation/generate";
import type { RotationRule } from "@/lib/rotation/types";

const eight = ["a", "b", "c", "d", "e", "f", "g", "h"];
const saturdays: RotationRule = {
  memberIds: eight,
  perShift: 2,
  period: "week",
  periodDays: null,
  startDate: "2026-11-02",
  startOffset: 0,
  weekdays: [6],
  closedDates: [],
  openHolidays: [],
  reinforcedDates: [],
};
const FROM = "2026-11-02";
const TO = "2028-12-31";

const count = (duties: { userIds: string[] }[]) => {
  const map = new Map<string, number>();
  for (const d of duties) for (const u of d.userIds) map.set(u, (map.get(u) ?? 0) + 1);
  return Object.fromEntries([...map].sort());
};
const lacking = (duties: { userIds: string[] }[], experienced: string[]) =>
  duties.filter((d) => !d.userIds.some((u) => experienced.includes(u))).length;

describe("experience rule (SPEC 12.57)", () => {
  it("changes nothing without experiencedIds or with an empty list", () => {
    const plain = generateDuties(saturdays, FROM, TO);
    expect(generateDuties({ ...saturdays, experiencedIds: undefined }, FROM, TO)).toEqual(plain);
    expect(generateDuties({ ...saturdays, experiencedIds: [] }, FROM, TO)).toEqual(plain);
  });

  it("4 experienced of 8: no duty without an experienced person, everyone once per round", () => {
    const experienced = ["a", "b", "c", "d"]; // round 0 would pair a+b and c+d without the rule
    const duties = generateDuties({ ...saturdays, experiencedIds: experienced }, FROM, TO);
    expect(lacking(duties, experienced)).toBe(0);
    for (let r = 0; r + 4 <= duties.length; r += 4) {
      expect(duties.slice(r, r + 4).flatMap((d) => d.userIds).sort()).toEqual(eight);
    }
  });

  it("3 experienced of 8: exactly one duty per round without, fairness unchanged", () => {
    const experienced = ["a", "d", "g"];
    const duties = generateDuties({ ...saturdays, experiencedIds: experienced }, FROM, TO);
    for (let r = 0; r + 4 <= duties.length; r += 4) {
      const round = duties.slice(r, r + 4);
      expect(round.flatMap((d) => d.userIds).sort()).toEqual(eight);
      expect(lacking(round, experienced)).toBe(1);
    }
    // Only complete rounds: a round cut off by TO may start with other people.
    const full = Math.floor(duties.length / 4) * 4;
    expect(count(duties.slice(0, full))).toEqual(count(generateDuties(saturdays, FROM, TO).slice(0, full)));
  });

  it("keeps the per-person counts with Jahresausgleich", () => {
    const yearly = { ...saturdays, yearlyFairness: true };
    const experienced = ["b", "e", "f", "h"];
    const duties = generateDuties({ ...yearly, experiencedIds: experienced }, FROM, TO);
    const plain = generateDuties(yearly, FROM, TO);
    const inYear = (list: typeof duties, year: string) => list.filter((d) => d.date.startsWith(year));
    for (const year of ["2026", "2027"]) expect(count(inYear(duties, year))).toEqual(count(inYear(plain, year)));
    // The last year's leftover seats may go to other people; how many get them stays the same.
    const spread = (list: typeof duties) => Object.values(count(inYear(list, "2028"))).sort();
    expect(spread(duties)).toEqual(spread(plain));
    expect(lacking(duties, experienced)).toBe(0);
  });

  it("leaves a round alone that already fits", () => {
    const experienced = ["a", "c", "e", "g"]; // round robin already fits
    const plain = generateDuties(saturdays, FROM, TO);
    expect(lacking(plain.slice(0, 4), experienced)).toBe(0);
    expect(generateDuties({ ...saturdays, experiencedIds: experienced }, FROM, TO).slice(0, 4)).toEqual(plain.slice(0, 4));
  });
});
