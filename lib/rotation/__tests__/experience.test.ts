// [fork] SPEC 12.57
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { activeExperienced, dutiesWithoutExperienced, experienceStatus, lacksExperienced } from "@/lib/rotation/experience";
import { markExperienced, seedDuties } from "@/lib/swap/__tests__/fixtures";

const NOW = new Date(2026, 9, 22, 12, 0); // Thu 2026-10-22 12:00
const at = (date: string, time: string) => {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(y, m - 1, d, hh, mm);
};

describe("experience status", () => {
  it("is inactive without the switch or without anyone marked", async () => {
    const s = await seedDuties();
    expect(activeExperienced(db, s.rotation.id)).toBeNull();
    markExperienced(s, [], true);
    expect(activeExperienced(db, s.rotation.id)).toBeNull();
    markExperienced(s, [s.m0], false);
    expect(activeExperienced(db, s.rotation.id)).toBeNull();
    expect(dutiesWithoutExperienced(db, s.rotation.id, NOW)).toEqual([]);
  });

  it("lists upcoming duties whose holders include nobody experienced", async () => {
    const s = await seedDuties();
    markExperienced(s, [s.m0]); // m0 holds 11-07 and 12-12
    expect([...activeExperienced(db, s.rotation.id)!]).toEqual([s.m0]);
    expect(dutiesWithoutExperienced(db, s.rotation.id, NOW).map((d) => d.date)).toEqual([
      "2026-11-14",
      "2026-11-21",
      "2026-11-28",
      "2026-12-05",
      "2026-12-19",
      "2026-12-26",
    ]);
    expect(lacksExperienced(db, s.duty("2026-11-07"), NOW)).toBe(false);
    expect(lacksExperienced(db, s.duty("2026-11-14"), NOW)).toBe(true);
    // Begun duties are not "upcoming": on the day itself only until the start (09:30).
    expect(lacksExperienced(db, s.duty("2026-11-14"), at("2026-11-15", "08:00"))).toBe(false);
    expect(lacksExperienced(db, s.duty("2026-11-14"), at("2026-11-14", "09:29"))).toBe(true);
    expect(lacksExperienced(db, s.duty("2026-11-14"), at("2026-11-14", "09:30"))).toBe(false);
    const datesAt = (now: Date) => dutiesWithoutExperienced(db, s.rotation.id, now).map((d) => d.date);
    expect(datesAt(at("2026-12-19", "09:00"))[0]).toBe("2026-12-19");
    expect(datesAt(at("2026-12-19", "10:00"))).toEqual(["2026-12-26"]);
    expect(experienceStatus(db, s.rotation.id, at("2026-12-13", "12:00"))).toEqual({
      required: true,
      marked: 1,
      duties: [
        { shiftId: s.duty("2026-12-19"), date: "2026-12-19", holderIds: expect.any(Array) },
        { shiftId: s.duty("2026-12-26"), date: "2026-12-26", holderIds: expect.any(Array) },
      ],
    });
  });
});
